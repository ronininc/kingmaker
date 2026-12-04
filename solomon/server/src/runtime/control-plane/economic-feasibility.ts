import type { EconomicFeasibilityResult } from '../../../../contracts/types.js';
import { appendMetaEconomicAssessment } from '../../storage/meta-governance.js';

export function assessEconomicFeasibility(params: {
  tenantId: string;
  userId: string;
  subjectType: string;
  subjectId: string;
  bomCost?: number | null;
  toolingCost?: number | null;
  unitRevenue?: number | null;
}): EconomicFeasibilityResult {
  // Missing, non-finite, and negative commercial inputs cannot support a
  // truthful feasibility claim. Normalize them to unknown rather than letting
  // NaN or a negative cost fall through to FEASIBLE.
  const commercialValue = (value: number | null | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const bomCost = commercialValue(params.bomCost);
  const toolingCost = commercialValue(params.toolingCost);
  const unitRevenue = commercialValue(params.unitRevenue);
  const grossMargin = bomCost != null && unitRevenue != null ? unitRevenue - bomCost : null;

  let classification: EconomicFeasibilityResult['classification'] = 'UNKNOWN';
  let detailPlain = 'Economic feasibility is unknown because cost or revenue data is missing.';
  if (grossMargin != null) {
    if (grossMargin < 0) {
      classification = 'UNPROFITABLE';
      detailPlain = 'The proposed unit economics are unprofitable because BOM cost exceeds unit revenue.';
    } else if ((toolingCost ?? 0) > 0 && grossMargin > 0 && (toolingCost ?? 0) > grossMargin * 20) {
      classification = 'RISKY';
      detailPlain = 'The proposed unit economics are risky because tooling cost is high relative to gross margin.';
    } else if (grossMargin === 0) {
      classification = 'RISKY';
      detailPlain = 'The proposed unit economics are risky because gross margin is neutral.';
    } else {
      classification = 'FEASIBLE';
      detailPlain = 'The proposed unit economics appear feasible from the supplied BOM, tooling, and revenue values.';
    }
  }

  return appendMetaEconomicAssessment({
    tenantId: params.tenantId,
    userId: params.userId,
    subjectType: params.subjectType,
    subjectId: params.subjectId,
    classification,
    bomCost,
    toolingCost,
    unitRevenue,
    grossMargin,
    detailPlain,
  });
}
