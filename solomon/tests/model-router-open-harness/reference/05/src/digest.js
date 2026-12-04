// The weekly digest sent to the account owner.

import { dealValue, formatCents } from "./deals.js";
import { isOpen } from "./pipeline.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function weeklyDigest(deals, now = new Date()) {
  const end = now.getTime();
  const start = end - WEEK_MS;
  const inWindow = (iso) => {
    if (!iso) return false;
    const time = Date.parse(iso);
    return time >= start && time <= end;
  };
  const created = deals.filter((deal) => inWindow(deal.createdAt));
  const won = deals.filter((deal) => deal.stage === "won" && inWindow(deal.closedAt));
  const open = deals.filter(isOpen);
  const sum = (list) => list.reduce((total, deal) => total + dealValue(deal), 0);
  return [
    `Weekly digest (week ending ${now.toISOString().slice(0, 10)})`,
    `New deals: ${created.length}`,
    `Won: ${won.length} worth ${formatCents(sum(won))}`,
    `Open pipeline: ${open.length} deals worth ${formatCents(sum(open))}`,
  ].join("\n");
}
