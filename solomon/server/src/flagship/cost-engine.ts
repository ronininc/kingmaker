import type { FlagshipBuildIntent, FlagshipBuildPackage, FlagshipCostResult, FlagshipSourcingResult } from '../../../contracts/flagship.js';

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function calculateGovernedCost(
  intent: FlagshipBuildIntent,
  buildPackage: FlagshipBuildPackage,
  sourcing: FlagshipSourcingResult,
): FlagshipCostResult {
  const fabricationUsd = roundCurrency((buildPackage.cost_model.estimated_material_grams * 0.14) + (buildPackage.cost_model.baseline_hours * 48));
  const sourcedComponentsUsd = roundCurrency(
    sourcing.supplierOptions
      .filter((option) => option.compatible)
      .slice(0, 3)
      .reduce((sum, option) => sum + option.priceUsd, 0),
  );
  const toolingAssemblyUsd = roundCurrency((intent.quantity * 12) + (intent.objectClass === 'structural_interfaces' ? 36 : 18));
  const subtotal = fabricationUsd + sourcedComponentsUsd + toolingAssemblyUsd;
  const contingencyRate = intent.objectClass === 'structural_interfaces' ? 0.22 : intent.objectClass === 'brackets' ? 0.16 : 0.14;
  const contingencyUsd = roundCurrency(subtotal * contingencyRate);
  const totalUsd = roundCurrency(subtotal + contingencyUsd);
  const varianceTrigger = intent.maxBudget !== undefined && totalUsd > intent.maxBudget;

  return {
    fabricationUsd,
    sourcedComponentsUsd,
    toolingAssemblyUsd,
    contingencyUsd,
    totalUsd,
    contingencyRate,
    confidenceScore: intent.uploadedDesigns && intent.uploadedDesigns.length > 0 ? 0.82 : 0.74,
    varianceTrigger,
    varianceReason: varianceTrigger
      ? `Estimated total of $${totalUsd.toFixed(2)} is above the stated budget of $${intent.maxBudget?.toFixed(2)}.`
      : null,
  };
}

