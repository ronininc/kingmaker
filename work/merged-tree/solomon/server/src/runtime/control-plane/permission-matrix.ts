import type { AuthAccountRole, CapabilityPermissionDecision, InternetModeToggle, RuntimeEditionId } from '../../../../contracts/types.js';
import { appendMetaPermissionDecision } from '../../storage/meta-governance.js';
import { getRuntimeEditionProfile, hasCoreSubsystem, hasDownloadableNodes } from '../edition-profile.js';
import { listInstalledNodes } from '../node-packs.js';
import { getRuntimePreferences } from '../runtime-preferences.js';
import { mapPermissionRecord } from './shared.js';

export type AuthorityMode = 'LOCAL_OWNER' | 'CLIENT' | 'SYSTEM';
export type HardwareReadinessState = 'READY' | 'LIMITED' | 'UNAVAILABLE';

function resolveAuthorityMode(role: AuthAccountRole | 'SYSTEM' | null | undefined): AuthorityMode {
  if (role === 'ROOT' || role === 'SYSTEM') return 'LOCAL_OWNER';
  return 'CLIENT';
}

function defaultRole(role: AuthAccountRole | 'SYSTEM' | null | undefined): AuthAccountRole | 'SYSTEM' {
  return role ?? 'CUSTOMER';
}

function installedEntitlements(): string[] {
  const profile = getRuntimeEditionProfile();
  const core = profile.coreSubsystems.map((subsystem) => `core:${subsystem.subsystemId}`);
  const nodes = listInstalledNodes()
    .filter((node) => node.enabled)
    .flatMap((node) => [`node:${node.nodeId}`, ...node.capabilities.map((capability) => `node-capability:${node.nodeId}:${capability}`)]);
  return [...core, ...nodes];
}

function isRootLike(role: AuthAccountRole | 'SYSTEM'): boolean {
  return role === 'ROOT' || role === 'SYSTEM';
}

function nodeIdFromCapability(capabilityKey: string): string | null {
  const match = capabilityKey.match(/^(?:workspace\.launch\.node|node\.execute):?([a-z0-9-_]+)/i);
  return match?.[1] ?? null;
}

function decideCapability(params: {
  capabilityKey: string;
  role: AuthAccountRole | 'SYSTEM';
  authorityMode: AuthorityMode;
  runtimeEdition: RuntimeEditionId;
  internetMode: InternetModeToggle;
  hardwareState: HardwareReadinessState;
}): Pick<CapabilityPermissionDecision, 'outcome' | 'reasonCode'> {
  const { capabilityKey, role, authorityMode, runtimeEdition, internetMode, hardwareState } = params;

  if (capabilityKey === 'workspace.open' || capabilityKey === 'workspace.close') {
    return { outcome: 'ALLOWED', reasonCode: 'WORKSPACE_NAV_ALLOWED' };
  }

  if (capabilityKey === 'workspace.launch.fabrication' || capabilityKey === 'fabrication.start') {
    return hasCoreSubsystem('fabrication')
      ? { outcome: 'ALLOWED', reasonCode: 'FABRICATION_CORE_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'FABRICATION_CORE_UNAVAILABLE' };
  }

  if (capabilityKey === 'workspace.launch.codegen' || capabilityKey === 'codegen.execute') {
    return hasCoreSubsystem('code_generation')
      ? { outcome: 'ALLOWED', reasonCode: 'CODEGEN_CORE_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'CODEGEN_CORE_UNAVAILABLE' };
  }

  if (capabilityKey.startsWith('crm.')) {
    if (!hasCoreSubsystem('crm')) {
      return { outcome: 'BLOCKED', reasonCode: 'CRM_CORE_UNAVAILABLE' };
    }
    if (runtimeEdition === 'FABRICATION_ONLY') {
      return { outcome: 'BLOCKED', reasonCode: 'FABRICATION_EDITION_CRM_BLOCKED' };
    }
    return role === 'CUSTOMER'
      ? { outcome: 'BLOCKED', reasonCode: 'CRM_ROLE_BLOCKED' }
      : { outcome: 'ALLOWED', reasonCode: 'CRM_ALLOWED' };
  }

  if (capabilityKey === 'fabrication.execute' || capabilityKey.startsWith('device.')) {
    if (hardwareState !== 'READY') {
      return { outcome: 'BLOCKED', reasonCode: 'HARDWARE_NOT_READY' };
    }
    return { outcome: 'ALLOWED', reasonCode: 'HARDWARE_ALLOWED' };
  }

  if (capabilityKey === 'node.install'
    || capabilityKey === 'node.remove'
    || capabilityKey === 'node.manage'
    || capabilityKey === 'distribution.node.attach') {
    if (!hasDownloadableNodes()) {
      return { outcome: 'BLOCKED', reasonCode: 'NODES_NOT_AVAILABLE_IN_EDITION' };
    }
    return isRootLike(role) && authorityMode === 'LOCAL_OWNER'
      ? { outcome: 'ALLOWED', reasonCode: 'ROOT_NODE_MANAGEMENT_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'ROOT_NODE_MANAGEMENT_REQUIRED' };
  }

  if (capabilityKey.startsWith('workspace.launch.node') || capabilityKey.startsWith('node.execute')) {
    const nodeId = nodeIdFromCapability(capabilityKey);
    const node = nodeId ? listInstalledNodes().find((entry) => entry.nodeId === nodeId && entry.enabled) : null;
    return node
      ? { outcome: 'ALLOWED', reasonCode: 'INSTALLED_NODE_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'NODE_NOT_INSTALLED' };
  }

  if (capabilityKey.startsWith('update.') || capabilityKey.startsWith('config.') || capabilityKey.startsWith('security.')) {
    return isRootLike(role) && authorityMode === 'LOCAL_OWNER'
      ? { outcome: 'ALLOWED', reasonCode: 'ROOT_PROTECTED_ACTION_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'ROOT_PROTECTED_ACTION_REQUIRED' };
  }

  if (capabilityKey.includes('online') || capabilityKey.includes('outbound')) {
    return internetMode === 'LOCAL_ONLY'
      ? { outcome: 'ALLOWED', reasonCode: 'ONLINE_ALLOWED' }
      : { outcome: 'BLOCKED', reasonCode: 'ONLINE_DISABLED' };
  }

  return { outcome: 'BLOCKED', reasonCode: 'UNKNOWN_CAPABILITY' };
}

export function evaluateCapabilityPermission(params: {
  tenantId: string;
  userId: string;
  capabilityKey: string;
  role?: AuthAccountRole | null;
  authorityMode?: AuthorityMode;
  runtimeEdition?: RuntimeEditionId;
  internetMode?: InternetModeToggle;
  sandboxMode?: string;
  hardwareState?: HardwareReadinessState;
}): CapabilityPermissionDecision {
  const role = defaultRole(params.role);
  const authorityMode = params.authorityMode ?? resolveAuthorityMode(params.role);
  const runtimeEdition = params.runtimeEdition ?? getRuntimeEditionProfile().editionId;
  const internetMode = params.internetMode ?? getRuntimePreferences().internetMode;
  const sandboxMode = params.sandboxMode ?? 'local';
  const hardwareState = params.hardwareState ?? 'READY';
  const decision = decideCapability({
    capabilityKey: params.capabilityKey,
    role,
    authorityMode,
    runtimeEdition,
    internetMode,
    hardwareState,
  });
  return mapPermissionRecord(
    appendMetaPermissionDecision({
      tenantId: params.tenantId,
      userId: params.userId,
      capabilityKey: params.capabilityKey,
      runtimeEdition,
      role,
      authorityMode,
      internetMode,
      sandboxMode,
      hardwareState,
      installedEntitlements: installedEntitlements(),
      outcome: decision.outcome,
      reasonCode: decision.reasonCode,
    }),
  );
}

export function resolveAuthorityModeForRole(role: AuthAccountRole | null | undefined): AuthorityMode {
  return resolveAuthorityMode(role);
}
