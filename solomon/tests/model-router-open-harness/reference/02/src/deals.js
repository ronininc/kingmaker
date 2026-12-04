// Deal records. A deal is
// { id, title, contactId, amountCents, discountPct, stage, createdAt, closedAt }.

export const STAGES = ["lead", "qualified", "proposal", "won", "lost"];

let nextId = 1;

export function createDeal({ title, contactId, amountCents, discountPct = 0, stage = "lead" }, now = new Date()) {
  if (!Number.isInteger(amountCents) || amountCents < 0) throw new Error("amountCents must be a non-negative integer");
  if (!STAGES.includes(stage)) throw new Error(`unknown stage ${stage}`);
  return {
    id: `d_${nextId++}`,
    title,
    contactId,
    amountCents,
    discountPct,
    stage,
    createdAt: now.toISOString(),
    closedAt: null,
  };
}

// The deal's value after its discount, in integer cents.
export function dealValue(deal) {
  return Math.round((deal.amountCents * (100 - deal.discountPct)) / 100);
}

export function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}
