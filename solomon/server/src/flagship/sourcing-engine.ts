import type { FlagshipBuildIntent, FlagshipBuildPackage, FlagshipSourcingResult } from '../../../contracts/flagship.js';
import { SOURCE_OPTIONS } from './catalog.js';

export function buildSourcingPlan(intent: FlagshipBuildIntent, buildPackage: FlagshipBuildPackage): FlagshipSourcingResult {
  const extractedComponents = [
    `${buildPackage.object_class} base body`,
    ...buildPackage.sourcing_requirements.hardware_candidates,
  ];

  const supplierOptions = SOURCE_OPTIONS.filter((option) => option.category !== 'donor');
  const donorOptions = intent.donorOptimization ? SOURCE_OPTIONS.filter((option) => option.category === 'donor') : [];

  return {
    extractedComponents,
    supplierOptions,
    donorOptions,
    summaryPlain: donorOptions.length > 0
      ? 'Solomon found standard supplier parts and a donor-stock option to reduce cost.'
      : 'Solomon found standard supplier parts for the governed plan.',
  };
}

