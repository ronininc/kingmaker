// OUTREACH VOICE GRAMMAR — what the owner says about the morning outreach batch (outbound slice 2, plan §4).
//
// The phrases themselves live in ONE place: the OUTREACH GRAMMAR block of contracts/outbound-wire.ts. This
// module runs that matcher and shapes its result into the CRM grammar's command union; the app runs a verbatim
// copy of the same block to decide when the Outreach board opens and stays open (tests/outbound-wire-contract
// fails on any drift). crm-engines.parseSingle asks this first, so every phrase routes to the crm lane
// ('precise'), and route-dispatch hands it to outreach-voice-plan before the CRM is ever resolved: none of these
// commands touches the CRM.
//
//   outreach-show      "show me today's outreach", "show me / open / display the outreach batch", "what's in it"
//   outreach-send-all  "send / approve the outreach batch", "approve today's outreach", "send all outreach";
//                      whole-utterance "send all" / "send them all" / "send all of them" (bare: board open only)
//   outreach-drop      whole-utterance "drop / remove number 3" (digits or words); "drop number 3 / drop Acme from
//                      the outreach batch"; "take Acme out of the outreach batch"
//   outreach-why-held  "why is Bravo held out of the outreach batch"; the bare "why is Bravo held out / back" only
//                      when Bravo is in a live batch (the name lookup below)
//   outreach-stop      "stop / pause / halt / kill outreach", "stop outbound", "stop all sending", "stop sending
//                      outreach", inside a longer sentence too ("never mind, stop outbound"). Checked before any
//                      negation guard: "stop outreach, don't send anything today" stops.
//   outreach-rearm     "re-arm / rearm / arm outreach (or outbound)"
//
// Collisions avoided on purpose: every phrase names the outreach batch (or is a bare whole utterance), nothing
// may follow the batch but "now / please / for today", and anything naming a campaign stays with the CRM's
// campaign grammar. "send outreach to the new leads", "approve the outbound purchase order", "kill outbound
// connections on port 22" and "why is my paycheck being held back" are not outreach commands.
import { matchOutreachPhrase, type OutreachPhraseKind } from '../../../contracts/outbound-wire.js';

export type OutreachCommand =
  | { kind: 'outreach-show' }
  | { kind: 'outreach-send-all'; bare: boolean }
  | { kind: 'outreach-drop'; index: number | null; name: string | null; bare: boolean }
  | { kind: 'outreach-why-held'; name: string }
  | { kind: 'outreach-stop' }
  | { kind: 'outreach-rearm' };

export type OutreachCommandKind = OutreachCommand['kind'];
export const OUTREACH_COMMAND_KINDS: readonly OutreachPhraseKind[] = ['outreach-show', 'outreach-send-all', 'outreach-drop', 'outreach-why-held', 'outreach-stop', 'outreach-rearm'];
/** The kinds that change something (the CRM grammar's ENGINE_WRITE_KINDS takes these). */
export const OUTREACH_WRITE_KINDS: readonly OutreachCommandKind[] = ['outreach-send-all', 'outreach-drop', 'outreach-stop', 'outreach-rearm'];

// The bare "why is X held back" is about outreach only when X is someone in a live batch. The router is pure and
// tenant-less, so the check is injected (outreach-voice-plan registers it; no lookup → not an outreach command).
let nameLookup: ((name: string) => boolean) | null = null;
export function setOutreachNameLookup(fn: ((name: string) => boolean) | null): void { nameLookup = fn; }

export function parseOutreachCommand(text: string): OutreachCommand | null {
  const m = matchOutreachPhrase(text);
  if (!m) return null;
  switch (m.kind) {
    case 'outreach-show': return { kind: 'outreach-show' };
    case 'outreach-send-all': return { kind: 'outreach-send-all', bare: m.bare };
    case 'outreach-drop': return { kind: 'outreach-drop', index: m.index, name: m.name, bare: m.bare };
    case 'outreach-why-held': {
      if (!m.name) return null;
      if (m.nameMustBeInBatch) {
        let known = false;
        try { known = nameLookup?.(m.name) === true; } catch { known = false; }
        if (!known) return null;
      }
      return { kind: 'outreach-why-held', name: m.name };
    }
    case 'outreach-stop': return { kind: 'outreach-stop' };
    case 'outreach-rearm': return { kind: 'outreach-rearm' };
    default: return null;
  }
}

export function isOutreachCommand(cmd: { kind: string } | null | undefined): cmd is OutreachCommand {
  return !!cmd && (OUTREACH_COMMAND_KINDS as readonly string[]).includes(cmd.kind);
}
