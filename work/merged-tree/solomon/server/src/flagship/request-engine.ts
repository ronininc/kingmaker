import type { FlagshipBuildIntent } from '../../../contracts/flagship.js';
import { DEFAULT_DIMENSIONS, inferObjectClass, SUPPORTED_OBJECT_CLASSES } from './catalog.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export function normalizeFlagshipIntent(input: Partial<FlagshipBuildIntent>): FlagshipBuildIntent {
  const objectClass = input.objectClass && SUPPORTED_OBJECT_CLASSES.includes(input.objectClass)
    ? input.objectClass
    : inferObjectClass(input.intent ?? input.objectName ?? 'generic structural interface');
  const fallbackDimensions = DEFAULT_DIMENSIONS[objectClass];

  return {
    tenantId: normalizeTenantId(input.tenantId),
    userId: input.userId ?? 'flagship-operator',
    runtimeVariant: input.runtimeVariant ?? 'consumer_mode',
    objectName: (input.objectName ?? 'Untitled flagship object').trim(),
    objectClass,
    intent: (input.intent ?? input.objectName ?? 'Create a governed build package').trim(),
    quantity: Math.max(1, Math.round(input.quantity ?? 1)),
    maxBudget: input.maxBudget,
    materialPreference: input.materialPreference ?? 'PETG',
    processPreference: input.processPreference ?? 'polymer_fabrication',
    dimensionsMm: {
      length: Math.max(20, Math.round(input.dimensionsMm?.length ?? fallbackDimensions.length)),
      width: Math.max(20, Math.round(input.dimensionsMm?.width ?? fallbackDimensions.width)),
      height: Math.max(5, Math.round(input.dimensionsMm?.height ?? fallbackDimensions.height)),
    },
    uploadedDesigns: input.uploadedDesigns ?? [],
    donorOptimization: input.donorOptimization ?? false,
    authorityDecision: input.authorityDecision,
  };
}

