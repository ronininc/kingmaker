// The sales pipeline: lead -> qualified -> proposal -> won (or lost at any point).

import { STAGES } from "./deals.js";

const NEXT = { lead: "qualified", qualified: "proposal", proposal: "won" };

// Moves a deal one stage forward. Returns a new deal object; never mutates.
// A won deal stays won. A lost deal cannot move.
export function advanceStage(deal, now = new Date()) {
  if (deal.stage === "lost") throw new Error("a lost deal cannot advance");
  if (deal.stage === "won") return { ...deal };
  const stage = NEXT[deal.stage];
  return { ...deal, stage, closedAt: stage === "won" ? now.toISOString() : deal.closedAt };
}

export function markLost(deal, now = new Date()) {
  if (deal.stage === "won") throw new Error("a won deal cannot be lost");
  return { ...deal, stage: "lost", closedAt: now.toISOString() };
}

export function isOpen(deal) {
  return deal.stage !== "won" && deal.stage !== "lost";
}

export function stageCounts(deals) {
  const counts = Object.fromEntries(STAGES.map((stage) => [stage, 0]));
  for (const deal of deals) counts[deal.stage] += 1;
  return counts;
}
