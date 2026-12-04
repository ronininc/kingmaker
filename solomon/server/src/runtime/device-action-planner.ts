// DEVICE-ACTION PLANNER — increment 4 of the device-orchestration loop: intent → DeviceAction.
//
// Turns a spoken/typed intent ("text Sarah: your order ships today", "DM @acme on instagram: thanks")
// into a governed DeviceAction the executor runs and the gate stops for confirmation. This is the
// DETERMINISTIC planner for the common, high-frequency comms actions; a general LLM/operator-brain
// planner (inspect an arbitrary app's DOM, plan arbitrary steps) layers ON TOP of this. Fail-closed:
// an intent it can't parse returns recognized:false and falls through to that general planner rather
// than guessing a device action.

import { planDeviceAction, type DeviceAction, type DeviceActionPlan, type DeviceSurface } from './device-action-governance.js';

export interface DeviceAppAdapter {
  app: string;
  surface: DeviceSurface;
  /** Web: origin/URL to open. Mac: the app name to activate. */
  target: string;
  /** Whether the app addresses a specific recipient/thread (DM/text) vs a broadcast (post). */
  addressed: boolean;
  composeSelector: string;
  sendSelector: string;
  sendVerb: string;
}

const APP_ADAPTERS: Record<string, DeviceAppAdapter> = {
  imessage: { app: 'imessage', surface: 'mac_app', target: 'Messages', addressed: true, composeSelector: 'message-field', sendSelector: 'send-button', sendVerb: 'send the iMessage' },
  sms: { app: 'sms', surface: 'mac_app', target: 'Messages', addressed: true, composeSelector: 'message-field', sendSelector: 'send-button', sendVerb: 'send the text' },
  gmail: { app: 'gmail', surface: 'web_app', target: 'https://mail.google.com/mail/u/0/', addressed: true, composeSelector: 'div[aria-label="Message Body"]', sendSelector: 'div[role="button"][data-tooltip^="Send"]', sendVerb: 'send the email' },
  instagram: { app: 'instagram', surface: 'web_app', target: 'https://www.instagram.com/direct/inbox/', addressed: true, composeSelector: 'textarea[placeholder^="Message"]', sendSelector: 'div[role="button"]:has-text("Send")', sendVerb: 'send the Instagram DM' },
  whatsapp: { app: 'whatsapp', surface: 'web_app', target: 'https://web.whatsapp.com/', addressed: true, composeSelector: 'div[contenteditable="true"][data-tab]', sendSelector: 'button[aria-label="Send"]', sendVerb: 'send the WhatsApp message' },
  discord: { app: 'discord', surface: 'web_app', target: 'https://discord.com/channels/@me', addressed: true, composeSelector: 'div[role="textbox"]', sendSelector: 'div[role="textbox"]', sendVerb: 'send the Discord message' },
};

const APP_ALIASES: Array<{ re: RegExp; app: string }> = [
  { re: /\b(?:imessage|i[- ]?message|text|txt)\b/i, app: 'imessage' },
  { re: /\bsms\b/i, app: 'sms' },
  { re: /\b(?:gmail|e-?mail|mail)\b/i, app: 'gmail' },
  { re: /\b(?:instagram|insta|ig)\b/i, app: 'instagram' },
  { re: /\bwhats\s?app\b/i, app: 'whatsapp' },
  { re: /\bdiscord\b/i, app: 'discord' },
];

export interface ParsedMessageIntent {
  app: string;
  recipient: string | null;
  message: string;
  verb: 'send' | 'post';
}

function truncate(s: string, n: number): string { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

export function parseMessageIntent(rawText: string): ParsedMessageIntent | null {
  const text = String(rawText ?? '').trim();
  if (!text) return null;

  // 1) Split header / message at the first strong delimiter (colon / "that" / "saying").
  let header = text;
  let message = '';
  const delim = text.match(/:|(?:\s+(?:that|saying|message)\s+)/i);
  if (delim && delim.index !== undefined) {
    header = text.slice(0, delim.index);
    message = text.slice(delim.index + delim[0].length).trim();
  }

  // 2) Verb + app are determined from the HEADER only (never the message body).
  const verb: 'send' | 'post' = /\bpost\b/i.test(header) ? 'post' : 'send';
  const onApp = header.match(/\b(?:on|to|via|in)\s+(instagram|insta|ig|whats\s?app|discord|imessage|sms|gmail|e-?mail|mail)\b/i);
  let app = onApp ? (APP_ALIASES.find((a) => a.re.test(onApp[1]))?.app ?? null) : null;
  if (!app) app = APP_ALIASES.find((a) => a.re.test(header))?.app ?? null;
  if (!app || !APP_ADAPTERS[app]) return null;

  // 3) Recipient (addressed sends only) + message-if-no-delimiter.
  let recipient: string | null = null;
  if (verb === 'send') {
    const cleaned = header
      .replace(/^\s*(?:please\s+|can you\s+|could you\s+)?/i, '')
      .replace(/\b(?:text|txt|sms|imessage|message|dm|email|e-?mail|tell|send|write)\b/gi, ' ')
      .replace(/\b(?:on|to|via|in)\s+(?:instagram|insta|ig|whats\s?app|discord|imessage|sms|gmail|e-?mail|mail)\b/gi, ' ')
      .replace(/\b(?:to|the)\b/gi, ' ')
      .replace(/[:,]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) {
      if (message) {
        recipient = cleaned || null;
      } else {
        // No delimiter: first token is the recipient, the rest is the message.
        const parts = cleaned.split(' ');
        recipient = parts[0] || null;
        message = parts.slice(1).join(' ').trim();
      }
    }
  } else if (!message) {
    message = header.replace(/^\s*(?:please\s+)?post\b/i, '').replace(/\b(?:on|to|via|in)\s+\w+/i, '').replace(/[:,]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  message = message.trim();
  if (!message) return null;
  return { app, recipient, message, verb };
}

export interface DeviceActionPlanResult {
  recognized: boolean;
  action?: DeviceAction;
  plan?: DeviceActionPlan;
  parsed?: ParsedMessageIntent;
  reason: string;
}

/**
 * Plan a device action from a natural-language intent. Produces navigate → (open recipient thread) →
 * type_draft → send/post, where only the send/post commits — so the returned plan REQUIRES_CONFIRM and
 * the loop stops for the operator's yes with the live screen. Unrecognised → recognized:false.
 */
export function planDeviceActionFromIntent(rawText: string): DeviceActionPlanResult {
  const parsed = parseMessageIntent(rawText);
  if (!parsed) {
    return { recognized: false, reason: 'No app + message could be parsed — not a recognised device comms action; falls through to the general planner.' };
  }
  const adapter = APP_ADAPTERS[parsed.app];

  const steps: DeviceAction['steps'] = [
    { kind: 'navigate', describe: adapter.surface === 'mac_app' ? `open ${adapter.target}` : `open ${adapter.app}`, target: adapter.target },
  ];
  if (adapter.addressed && parsed.recipient) {
    // Opening a thread is reversible navigation, NOT a commit — kept benign so the gate stops only at send.
    steps.push({ kind: 'select', describe: `open the conversation with ${parsed.recipient}`, target: `__recipient__:${parsed.recipient}` });
  }
  steps.push({ kind: 'type_draft', describe: `type: "${truncate(parsed.message, 80)}"`, target: adapter.composeSelector, text: parsed.message });
  steps.push({ kind: parsed.verb === 'post' ? 'post' : 'send', describe: adapter.sendVerb, target: adapter.sendSelector, verifyText: truncate(parsed.message, 40) });

  const action: DeviceAction = { surface: adapter.surface, appTarget: adapter.target, intent: text0(rawText), steps };
  const plan = planDeviceAction(action);
  return {
    recognized: true, action, plan, parsed,
    reason: `Planned: ${parsed.verb} ${parsed.recipient ? `to ${parsed.recipient} ` : ''}on ${parsed.app}. ${plan.verdict === 'REQUIRES_CONFIRM' ? `Stops for your yes before I ${adapter.sendVerb}.` : plan.verdict}`,
  };
}

function text0(s: string): string { return String(s ?? '').trim().slice(0, 400); }
