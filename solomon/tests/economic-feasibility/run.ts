#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-economic-feasibility-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON ECONOMIC FEASIBILITY VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { assessEconomicFeasibility } = await import('../../server/src/runtime/control-plane/economic-feasibility.js');

  const feasible = assessEconomicFeasibility({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'fabrication_session',
    subjectId: 'fab-1',
    bomCost: 12,
    toolingCost: 50,
    unitRevenue: 45,
  });
  const unprofitable = assessEconomicFeasibility({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'fabrication_session',
    subjectId: 'fab-2',
    bomCost: 60,
    toolingCost: 5,
    unitRevenue: 40,
  });
  const unknown = assessEconomicFeasibility({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'fabrication_session',
    subjectId: 'fab-3',
  });
  const invalid = assessEconomicFeasibility({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'fabrication_session',
    subjectId: 'fab-invalid',
    bomCost: Number.NaN,
    toolingCost: -50,
    unitRevenue: 100,
  });

  harness.check(
    'ECO-01 feasible builds are flagged truthfully',
    feasible.classification === 'FEASIBLE',
    `${feasible.classification}/${feasible.detailPlain}`,
  );
  harness.check(
    'ECO-02 obviously unprofitable builds are blocked from false optimism',
    unprofitable.classification === 'UNPROFITABLE',
    `${unprofitable.classification}/${unprofitable.detailPlain}`,
  );
  harness.check(
    'ECO-03 missing commercial data stays unknown instead of overstated',
    unknown.classification === 'UNKNOWN',
    `${unknown.classification}/${unknown.detailPlain}`,
  );
  harness.check(
    'ECO-04 invalid commercial values stay unknown instead of becoming feasible',
    invalid.classification === 'UNKNOWN'
      && invalid.bomCost === null
      && invalid.toolingCost === null,
    `${invalid.classification}/bom=${invalid.bomCost}/tooling=${invalid.toolingCost}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
