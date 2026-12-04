import {
  capabilitiesForObjectiveText,
  listServiceCapabilities,
  providerReadiness,
  type ServiceCapability,
  type ServiceFamily,
  type ServiceProvider,
} from './service-capability-registry.js';

export type CapabilityResolutionStatus = 'READY' | 'PARTIAL' | 'CONFIG_REQUIRED' | 'OPTIONAL_AVAILABLE' | 'UNSUPPORTED';

export interface CapabilityProviderResolution {
  capability: ServiceCapability;
  readiness: ReturnType<typeof providerReadiness>;
  missingEnv: string[];
}

export interface CapabilityFamilyResolution {
  family: ServiceFamily;
  status: CapabilityResolutionStatus;
  defaultCapabilities: CapabilityProviderResolution[];
  optionalCapabilities: CapabilityProviderResolution[];
  selectedProvider?: ServiceProvider;
  requiredAction: string;
}

export interface CapabilityResolutionPlan {
  objectiveText: string;
  status: CapabilityResolutionStatus;
  families: CapabilityFamilyResolution[];
  selectedCapabilityIds: string[];
  optionalToggleIds: string[];
  missingConnectorEnv: string[];
  summary: string;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function missingEnvFor(capability: ServiceCapability, env: Record<string, unknown>): string[] {
  return (capability.requiredEnv ?? []).filter((key) => !env[key]);
}

function groupByFamily(capabilities: ServiceCapability[]): Map<ServiceFamily, ServiceCapability[]> {
  const grouped = new Map<ServiceFamily, ServiceCapability[]>();
  for (const capability of capabilities) {
    const existing = grouped.get(capability.family) ?? [];
    existing.push(capability);
    grouped.set(capability.family, existing);
  }
  return grouped;
}

function statusFor(defaults: CapabilityProviderResolution[], optionals: CapabilityProviderResolution[]): CapabilityResolutionStatus {
  if (!defaults.length && !optionals.length) return 'UNSUPPORTED';
  if (defaults.some((item) => item.readiness === 'READY' || item.readiness === 'MANUAL_ONLY')) return 'READY';
  if (defaults.length && defaults.every((item) => item.readiness === 'CONFIG_REQUIRED')) return 'CONFIG_REQUIRED';
  if (optionals.length) return 'OPTIONAL_AVAILABLE';
  return 'PARTIAL';
}

function requiredActionFor(status: CapabilityResolutionStatus, family: ServiceFamily): string {
  if (status === 'READY') return `Use ready ${family} capability in execution graph.`;
  if (status === 'CONFIG_REQUIRED') return `Configure provider credentials for ${family} before execution.`;
  if (status === 'OPTIONAL_AVAILABLE') return `Enable optional connector toggle for ${family} if the company uses a long-tail tool.`;
  if (status === 'UNSUPPORTED') return `No supported ${family} capability is registered.`;
  return `Review partial ${family} capability coverage.`;
}

export function resolveCapabilitiesForObjective(params: {
  objectiveText: string;
  env?: Record<string, unknown>;
  includeOptional?: boolean;
}): CapabilityResolutionPlan {
  const env = params.env ?? {};
  const defaults = capabilitiesForObjectiveText(params.objectiveText);
  const optionals = params.includeOptional ? listServiceCapabilities({ includeOptional: true }).filter((capability) => capability.mode === 'OPTIONAL_TOGGLE') : [];
  const groupedDefaults = groupByFamily(defaults);
  const groupedOptionals = groupByFamily(optionals);
  const families = unique<ServiceFamily>([...groupedDefaults.keys(), ...groupedOptionals.keys()]);

  const familyResolutions = families.map<CapabilityFamilyResolution>((family) => {
    const defaultCapabilities = (groupedDefaults.get(family) ?? []).map<CapabilityProviderResolution>((capability) => ({
      capability,
      readiness: providerReadiness(capability, env),
      missingEnv: missingEnvFor(capability, env),
    }));
    const optionalCapabilities = (groupedOptionals.get(family) ?? []).map<CapabilityProviderResolution>((capability) => ({
      capability,
      readiness: providerReadiness(capability, env),
      missingEnv: missingEnvFor(capability, env),
    }));
    const status = statusFor(defaultCapabilities, optionalCapabilities);
    const selected = defaultCapabilities.find((item) => item.readiness === 'READY') ?? defaultCapabilities.find((item) => item.readiness === 'MANUAL_ONLY') ?? defaultCapabilities[0] ?? optionalCapabilities[0];

    return {
      family,
      status,
      defaultCapabilities,
      optionalCapabilities,
      selectedProvider: selected?.capability.provider,
      requiredAction: requiredActionFor(status, family),
    };
  });

  const selectedCapabilityIds = familyResolutions.flatMap((family) => family.defaultCapabilities
    .filter((item) => item.readiness === 'READY' || item.readiness === 'MANUAL_ONLY')
    .map((item) => item.capability.id));
  const optionalToggleIds = familyResolutions.flatMap((family) => family.optionalCapabilities.map((item) => item.capability.id));
  const missingConnectorEnv = unique(familyResolutions.flatMap((family) => family.defaultCapabilities.flatMap((item) => item.missingEnv)));
  const readyCount = familyResolutions.filter((family) => family.status === 'READY').length;
  const configCount = familyResolutions.filter((family) => family.status === 'CONFIG_REQUIRED').length;
  const unsupportedCount = familyResolutions.filter((family) => family.status === 'UNSUPPORTED').length;

  let status: CapabilityResolutionStatus = 'READY';
  if (unsupportedCount) status = 'UNSUPPORTED';
  else if (configCount) status = readyCount ? 'PARTIAL' : 'CONFIG_REQUIRED';
  else if (familyResolutions.some((family) => family.status === 'OPTIONAL_AVAILABLE')) status = 'OPTIONAL_AVAILABLE';

  return {
    objectiveText: params.objectiveText,
    status,
    families: familyResolutions,
    selectedCapabilityIds,
    optionalToggleIds,
    missingConnectorEnv,
    summary: `Resolved ${familyResolutions.length} service family requirement(s). Ready families: ${readyCount}. Config-required families: ${configCount}. Unsupported families: ${unsupportedCount}.`,
  };
}
