import type { FlagshipBuildPackage, FlagshipValidationResult } from '../../../contracts/flagship.js';

export function validateBuildPackage(buildPackage: FlagshipBuildPackage): FlagshipValidationResult {
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const structuralNotes: string[] = [];
  const dims = buildPackage.geometry_metadata.dimensions_mm;

  if (dims.length > 600 || dims.width > 600 || dims.height > 300) {
    blockedReasons.push('Part envelope exceeds the supported baseline fabrication envelope.');
  }

  if (buildPackage.object_class === 'panels' && dims.height > 20) {
    warnings.push('Panel thickness is above the normal thin-panel range and may need process review.');
  }

  if (buildPackage.object_class === 'structural_interfaces' && buildPackage.material_rules.preferred_material === 'ABS') {
    warnings.push('Vehicle-facing interface parts may need a higher heat tolerance review.');
  }

  structuralNotes.push(`Envelope volume is ${buildPackage.geometry_metadata.envelope_volume_mm3.toLocaleString()} mm^3.`);
  structuralNotes.push(`Preferred process is ${buildPackage.process_rules.preferred_process}.`);

  const state: FlagshipValidationResult['state'] = blockedReasons.length > 0
    ? 'BLOCKED'
    : warnings.length > 0
      ? 'CONDITIONAL'
      : 'APPROVED';

  return {
    state,
    manufacturable: blockedReasons.length === 0,
    compatibilityPassed: blockedReasons.length === 0,
    structuralNotes,
    warnings,
    blockedReasons,
  };
}

