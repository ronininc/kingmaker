import type { OperatingState } from '../storage/operating-system.js';
import { buildAttackOrder, type AttackOrderReport } from './attack-order-engine.js';

export interface FounderOperationsBriefing {
  tenantId: string;
  generatedAt: string;
  attackOrder: AttackOrderReport;
  founderQueue: {
    pendingReviews: number;
    blockedItems: number;
    activeTasks: number;
    recommendedFocusPlain: string;
  };
  revenueFocusPlain: string;
  riskFocusPlain: string;
  executionFocusPlain: string;
  morningBriefingPlain: string;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function buildFounderOperationsBriefing(state: OperatingState): FounderOperationsBriefing {
  const attackOrder = buildAttackOrder(state, 10);
  const top = attackOrder.topItems[0];
  const revenueItem = attackOrder.topItems.find((item) => item.revenueScore >= 60);
  const riskItem = attackOrder.topItems.find((item) => item.riskReductionScore >= 60 || item.category === 'FOUNDER_REVIEW');
  const executionItem = attackOrder.topItems.find((item) => item.itemType === 'TASK' || item.itemType === 'OBJECTIVE');

  const recommendedFocusPlain = top
    ? `Attack first: ${top.title}. Reason: ${top.reasonPlain}`
    : 'No ranked work exists yet. Materialize a transformation plan to create operating work.';

  const revenueFocusPlain = revenueItem
    ? `Revenue focus: ${revenueItem.title}.`
    : 'No direct revenue lever is currently visible in the operating state.';

  const riskFocusPlain = riskItem
    ? `Risk/founder focus: ${riskItem.title}.`
    : 'No urgent founder or risk item is currently visible.';

  const executionFocusPlain = executionItem
    ? `Execution focus: ${executionItem.title}. Next: ${executionItem.nextActionPlain}`
    : 'No execution task is currently available.';

  const morningBriefingPlain = [
    'KINGMAKER BRIEFING',
    '',
    recommendedFocusPlain,
    revenueFocusPlain,
    riskFocusPlain,
    executionFocusPlain,
    '',
    `Queue: ${plural(attackOrder.founderReviewCount, 'founder review')}, ${plural(attackOrder.blockedCount, 'blocked item')}, ${plural(attackOrder.activeTaskCount, 'active task')}.`,
    attackOrder.summaryPlain,
  ].join('\n');

  return {
    tenantId: state.tenantId,
    generatedAt: new Date().toISOString(),
    attackOrder,
    founderQueue: {
      pendingReviews: attackOrder.founderReviewCount,
      blockedItems: attackOrder.blockedCount,
      activeTasks: attackOrder.activeTaskCount,
      recommendedFocusPlain,
    },
    revenueFocusPlain,
    riskFocusPlain,
    executionFocusPlain,
    morningBriefingPlain,
  };
}
