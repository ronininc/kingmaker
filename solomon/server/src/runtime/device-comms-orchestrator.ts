// DEVICE COMMS ORCHESTRATOR — increment 7 of the device-orchestration loop: the seam that chains the six
// proven-in-isolation pieces into one lane. A spoken/typed "text Sarah: your order ships today" flows:
//   planDeviceActionFromIntent (4)  →  resolveRecipient (6)  →  MacDeviceActuator (5)  →  executeDeviceAction (2)
// i.e. intent → parse → resolve the NAME to a sendable handle (fail-closed) → build the recipient-bound
// actuator → return a governed, gated action the caller confirms and executes.
//
// It FAILS CLOSED before any actuator exists: an unrecognised intent, an unknown/ambiguous recipient, or a
// non-Mac app never yields something sendable — it returns a status the operator (or the voice/UI layer)
// resolves first. Only 'ready_to_confirm' carries an actuator, and even then the send stops at the gate
// for the live-screen yes. This orchestrator wires the MAC lane (iMessage/SMS); web apps (gmail/instagram)
// go through the browser actuator lane.
//
// Two-step execute the caller performs on 'ready_to_confirm':
//   const s1 = await executeDeviceAction(result.action, result.actuator);            // → AWAITING_CONFIRM + pinned screen
//   // show s1.liveEvidence + result.narration, get the operator's yes, then:
//   const s2 = await executeDeviceAction(result.action, result.actuator, { resumeFrom: s1.pendingStep, confirmed: true });

import { planDeviceActionFromIntent, type ParsedMessageIntent } from './device-action-planner.js';
import { resolveRecipient, macContactsSource, crmContactsSource, type ContactSource, type ContactResolution } from './contact-resolver.js';
import { MacDeviceActuator, execFileRunner, type ExecRunner, type MacMessageService } from './mac-device-actuator.js';
import { planDeviceAction, type DeviceAction, type DeviceActionPlan } from './device-action-governance.js';

export type CommsTurnStatus = 'ready_to_confirm' | 'ambiguous' | 'not_found' | 'unrecognized' | 'unsupported_surface' | 'refused';

export interface CommsTurnResult {
  status: CommsTurnStatus;
  intent: string;
  parsed?: ParsedMessageIntent;
  resolution?: ContactResolution;
  /** Present only on 'ready_to_confirm': the governed action + its plan + the recipient-bound actuator. */
  action?: DeviceAction;
  plan?: DeviceActionPlan;
  actuator?: MacDeviceActuator;
  contactName?: string;
  handle?: string;
  service?: MacMessageService;
  /** What Solomon says out loud. */
  narration: string;
  reason: string;
}

export interface CommsTurnDeps {
  /** Contact sources for name→handle resolution (macOS Contacts + optional CRM). */
  sources: ContactSource[];
  /** Runner for the constructed actuator; defaults to the real execFile runner. */
  runner?: ExecRunner;
}

const MAC_APPS = new Set(['imessage', 'sms']);
function truncate(s: string, n: number): string { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

// Words that commonly LEAD a message body even when capitalized (STT/user capitalization), so they are
// NOT treated as a surname after a resolved single-word recipient. Keeps "text Mike Please call me" a
// message to Mike rather than a lookup of "Mike Please".
const MESSAGE_LEAD_WORDS = new Set([
  'the', 'your', 'you', 'i', 'a', 'an', 'that', 'this', 'please', 'thanks', 'thank', 'hey', 'hi', 'hello',
  'call', 'can', 'could', 'would', 'will', 'we', 'let', 'tell', 'ask', 'remind', 'send', 'meet', 'meeting',
  'urgent', 'tomorrow', 'today', 'tonight', 'now', 'asap', 'about', 're', 'good', 'happy', 'sorry',
]);
/**
 * True when a token following a resolved single-word recipient looks like a NAME continuation (a
 * capitalized alphabetic surname) rather than the start of the message body. Used only when the whole
 * two-word run failed to resolve, to decide whether the recipient boundary is ambiguous.
 */
function looksLikeNameContinuation(word: string | undefined): boolean {
  if (!word) return false;
  if (!/^[A-Z][a-zA-Z'’-]{1,}$/.test(word)) return false; // Capitalized + alphabetic (O'Brien, Smith-Jones ok)
  return !MESSAGE_LEAD_WORDS.has(word.toLowerCase());
}

/**
 * Plan one comms turn end-to-end. Returns a fail-closed status; only 'ready_to_confirm' carries an
 * actuator + action ready to run through the gated executor (which still stops for the live-screen yes).
 */
export async function planCommsTurn(intent: string, deps: CommsTurnDeps): Promise<CommsTurnResult> {
  const planned = planDeviceActionFromIntent(intent);
  if (!planned.recognized || !planned.parsed) {
    return { status: 'unrecognized', intent, narration: "I couldn't turn that into a message to send.", reason: planned.reason };
  }
  const parsed = planned.parsed;

  // This orchestrator wires the MAC lane; a web-app intent belongs to the browser actuator lane.
  if (!MAC_APPS.has(parsed.app)) {
    return { status: 'unsupported_surface', intent, parsed, narration: `Sending on ${parsed.app} goes through the browser lane, not the Mac lane.`, reason: `App "${parsed.app}" is not an iMessage/SMS surface.` };
  }
  if (parsed.verb !== 'send' || !parsed.recipient) {
    return { status: 'not_found', intent, parsed, narration: 'Who should I text? I need a name, number, or email.', reason: 'No recipient parsed for a Mac send.' };
  }

  const service: MacMessageService = parsed.app === 'sms' ? 'sms' : 'imessage';

  // A no-delimiter intent ("text Sarah Chen your order ships today") makes the PLANNER guess the first token
  // as the whole recipient, which can split a multi-word name ("Sarah" + "Chen your order…") and corrupt the
  // message. HERE — where contacts exist — refine that guess: pick the LONGEST leading run of words that
  // resolves to a single contact, keeping the name whole and out of the message. A delimiter (colon / "that"
  // / "saying") is authoritative, so this only runs when the raw intent had none.
  const hadDelimiter = /:|(?:\s+(?:that|saying|message)\s+)/i.test(intent);
  let recipientQuery = parsed.recipient;
  let message = parsed.message;
  let resolution = await resolveRecipient(recipientQuery, deps.sources);
  if (!hadDelimiter) {
    const words = `${parsed.recipient} ${parsed.message}`.split(/\s+/).filter(Boolean);
    let refinedByLongerRun = false;
    for (let n = Math.min(words.length - 1, 4); n >= 2; n -= 1) {
      const candidate = words.slice(0, n).join(' ');
      const r = await resolveRecipient(candidate, deps.sources);
      if (r.status === 'resolved' || r.status === 'passthrough') {
        recipientQuery = candidate; message = words.slice(n).join(' '); resolution = r; refinedByLongerRun = true; break;
      }
    }
    // The first token resolved but NO longer run did, and the word after it looks like a NAME continuation
    // ("text John Smith the shipment arrived" — John resolves, "John Smith" does not): the recipient
    // boundary is genuinely ambiguous, so refuse rather than sending to the first token with the surname
    // bled into the message. A clearly non-name continuation ("text Mike urgent meeting at 3") keeps the
    // single-word recipient. A delimiter would have made this authoritative, so this only runs without one.
    if (!refinedByLongerRun
      && (resolution.status === 'resolved' || resolution.status === 'passthrough')
      && parsed.recipient.split(/\s+/).filter(Boolean).length === 1
      && looksLikeNameContinuation(words[1])) {
      const fullName = `${recipientQuery} ${words[1]}`;
      return {
        status: 'ambiguous', intent, parsed, resolution,
        narration: `Did you mean to text ${recipientQuery}? I couldn't find "${fullName}" in your contacts — if that's the full name, say it with a colon ("text ${fullName}: your message") or give their number.`,
        reason: `No-delimiter recipient boundary is ambiguous: "${recipientQuery}" resolves but the name-like "${fullName}" does not; refusing to send "${words[1]} …" as message text.`,
      };
    }
  }

  if (resolution.status === 'not_found') {
    return { status: 'not_found', intent, parsed, resolution, narration: `I couldn't find "${recipientQuery}" in your contacts — what's their number or email?`, reason: resolution.reason };
  }
  if (resolution.status === 'ambiguous') {
    // The operator disambiguates (a follow-up turn naming the specific number/email resolves via passthrough).
    return { status: 'ambiguous', intent, parsed, resolution, narration: resolution.reason, reason: resolution.reason };
  }

  // passthrough | resolved → we have a sendable handle.
  const handle = resolution.handle;

  // An explicit SMS (text) whose recipient resolves ONLY to an email cannot be honoured: SMS-to-email is
  // impossible, and silently switching to iMessage would send on a channel the operator never approved.
  // Block and ask for a phone number instead of changing the approved channel at execution time.
  if (service === 'sms' && resolution.kind === 'email') {
    return { status: 'not_found', intent, parsed, resolution, narration: `"${recipientQuery}" only has an email on file, and a text (SMS) needs a phone number. What's their mobile number?`, reason: `Explicit SMS request resolved to an email handle (${handle}); refusing to silently switch to iMessage.` };
  }

  const contactName = resolution.status === 'resolved' ? resolution.contactName : handle;
  // Every downstream surface (action, narration, deviceSend binding, send-gate re-check) rides on this ONE
  // refined parse, so the recipient/message the operator confirms is exactly what gets sent.
  const refinedParsed: ParsedMessageIntent = { ...parsed, recipient: recipientQuery, message };
  const action: DeviceAction = {
    surface: 'mac_app', appTarget: 'Messages', intent,
    steps: [
      { kind: 'navigate', describe: `open Messages to ${contactName}`, target: 'Messages' },
      { kind: 'type_draft', describe: `type: "${truncate(message, 80)}"`, target: 'message-field', text: message },
      { kind: 'send', describe: `send the ${service === 'sms' ? 'text' : 'iMessage'} to ${contactName} (${handle})`, target: 'send-button', verifyText: truncate(message, 40) },
    ],
  };
  const plan = planDeviceAction(action);
  const actuator = new MacDeviceActuator({ recipient: handle, service, runner: deps.runner });

  const confirmNote = resolution.status === 'resolved' && resolution.needsHandleConfirm ? ` (they have other handles — confirm ${handle} is the right one)` : '';
  return {
    status: 'ready_to_confirm', intent, parsed: refinedParsed, resolution, action, plan, actuator, contactName, handle, service,
    narration: `I'll ${service === 'sms' ? 'text' : 'iMessage'} ${contactName} at ${handle}${confirmNote}: "${message}". I'll show you the live Messages screen and wait for your yes before it sends.`,
    reason: `Resolved "${recipientQuery}" → ${handle}; plan ${plan.verdict}.`,
  };
}

/** Build the Mac lane's contact sources: macOS Contacts, plus the CRM when a name-search fn is supplied
 *  (the caller injects a crm_customers query, keeping this decoupled from crm-core storage). */
export function buildMacCommsSources(opts: {
  runner?: ExecRunner;
  crmSearch?: (query: string) => Promise<Array<{ fullName: string; phone?: string; email?: string; id?: string }>> | Array<{ fullName: string; phone?: string; email?: string; id?: string }>;
} = {}): ContactSource[] {
  const runner = opts.runner ?? execFileRunner;
  const sources: ContactSource[] = [macContactsSource(runner)];
  if (opts.crmSearch) sources.push(crmContactsSource(opts.crmSearch));
  return sources;
}
