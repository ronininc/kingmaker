// PROHIBITED CONTROL LABEL: the effect model's verdict on ONE control label, for the legacy device lanes
// (voice-device-lane.ts, ghost-control-actuator.ts) that press a control by its label without going through
// the broker. A label the effect model makes PROHIBITED is refused before anything is pressed: a money action
// ('Buy', 'Pay', 'Checkout', 'Place order', 'Subscribe', 'Donate', 'Transfer', 'Withdraw', 'Send money') or a
// credential/card control ('Password', 'Card number', 'CVV', a Luhn-valid number), and the spoken answer is the
// broker's own hand-off line.
//
// The lexicon is NOT copied: the label is classified by the same DefaultEffectModel the control surface uses, so
// its folding (fullwidth, invisible characters, homoglyphs, accents, camelCase, compaction) applies unchanged. No
// provider hint is read (a pure lexical verdict, no I/O). Whatever money policy the effect model applies applies
// here too: a label it does not make PROHIBITED is not refused here, and is left to the actuator's own money tier.

import type { ToolDescriptor } from '../contracts.js';
import { createEffectModel, type DefaultEffectModel } from './effect-model.js';
import { SPOKEN } from './broker.js';

/** The control-surface answer for a refused step: "That step needs you: … or move money. …" */
export const PROHIBITED_CONTROL_SPOKEN = SPOKEN.prohibited;

// A click at the mac.click floor (YELLOW): the effect model may only raise it.
const CLICK: ToolDescriptor = {
  toolId: 'mac.click', providerId: 'mac', source: 'mac', title: 'Click a control', description: 'Clicks one on-screen control by its label.',
  inputSchema: { type: 'object' }, riskTier: 'YELLOW', actionClass: 'mac.click', reversible: false, externalWrite: false, movesMoney: false,
  touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: [], verbs: [], latencyClass: 'fast',
};

let model: DefaultEffectModel | null = null;

/** The effect-model reasons a control label is PROHIBITED for ('lexicon:PROHIBITED:buy(control)', …), or null. */
export function prohibitedControlLabel(label: unknown): string[] | null {
  const text = typeof label === 'string' ? label.trim() : '';
  if (!text) return null;
  model ??= createEffectModel({ providerHint: () => null });
  const verdict = model.classify(CLICK, { toolId: CLICK.toolId, args: { label: text } }, { targetLabel: text });
  return verdict.tier === 'PROHIBITED' ? verdict.reasons.filter((r) => !r.startsWith('floor:')) : null;
}
