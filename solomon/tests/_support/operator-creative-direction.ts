// OPERATOR CREATIVE DIRECTION — drive the human-taste gate the way the live turn does.
//
// Since 693ced3a the create (media) and fabrication lanes will not produce anything until
// the operator has given six pieces of direction (purpose/audience, meaning, visual taste,
// must-have, must-avoid, success test). Fields the request itself literally answers are
// derived; the rest come back as NEEDS `human.media.<field>` / `human.fabrication.<field>`.
// That gate is deliberate doctrine (HUMAN_TASTE_IS_AUTHORITY) — a suite must not bypass it.
//
// This helper answers it through the SAME path routes/conversation.ts uses for a spoken
// reply: re-plan the ORIGINAL transcript with answeredSlotId/answeredSlotValue. Nothing
// is written to the intake store behind the dispatcher's back, so the gate is exercised,
// not skipped. `asked` records which fields the gate actually asked for, so a suite can
// assert the gate fired before production became READY.

export type CreativeField = 'purposeAudience' | 'meaningStory' | 'visualTaste' | 'mustHave' | 'mustAvoid' | 'successTest';

export const OPERATOR_DIRECTION: Record<CreativeField, string> = {
  purposeAudience: 'Local fans and customers in Phoenix; it runs on social and printed at the venue.',
  meaningStory: 'Opening night energy: the team is back and the city should show up.',
  visualTaste: 'Bold, high-contrast, athletic; think arena lights, not clip-art.',
  mustHave: 'The team or business name, large and legible.',
  mustAvoid: 'Stock clip-art, invented facts, fake prices.',
  successTest: 'The name reads from across a room and nothing on it is invented.',
};

const DIRECTION_SLOT = /^human\.(?:media|fabrication)\.(purposeAudience|meaningStory|visualTaste|mustHave|mustAvoid|successTest)$/;

type AnyPlan = { kind: string; slotId?: string; question?: string } & Record<string, unknown>;
type Planner<P extends AnyPlan> = (route: any, ctx: any) => Promise<P>;

export async function planWithOperatorDirection<P extends AnyPlan>(
  planRoute: Planner<P>,
  route: string,
  ctx: Record<string, unknown>,
  answers: Record<CreativeField, string> = OPERATOR_DIRECTION,
): Promise<{ plan: P; asked: CreativeField[]; answered: CreativeField[] }> {
  const asked: CreativeField[] = [];
  const answered: CreativeField[] = [];
  let plan = await planRoute(route, ctx);
  // Six fields at most; one extra turn guards against a field that refuses to record.
  for (let turn = 0; turn < 7 && plan.kind === 'NEEDS'; turn++) {
    const field = DIRECTION_SLOT.exec(String(plan.slotId ?? ''))?.[1] as CreativeField | undefined;
    if (!field) break; // a different, non-direction NEEDS — hand it back to the suite unchanged
    if (asked.includes(field)) throw new Error(`creative direction field ${field} was asked twice — the answer did not record`);
    asked.push(field);
    answered.push(field);
    plan = await planRoute(route, { ...ctx, answeredSlotId: plan.slotId, answeredSlotValue: answers[field] });
  }
  // BUILD FIRST, ASK AS YOU GO (operator decision 2026-09-27): a create request now STARTS on turn one and
  // its open direction rides the result as a follow-up question, so the gate no longer answers NEEDS. The
  // operator still directs it the same way — each answer re-plans the original transcript with
  // answeredSlotId/answeredSlotValue (the spoken-reply path) — so answer every field still unanswered.
  const media = route === 'create';
  if (asked.length === 0 && plan.kind === 'READY' && media) {
    for (const field of Object.keys(answers) as CreativeField[]) {
      plan = await planRoute(route, { ...ctx, answeredSlotId: `human.media.${field}`, answeredSlotValue: answers[field] });
      answered.push(field);
    }
  }
  return { plan, asked, answered };
}
