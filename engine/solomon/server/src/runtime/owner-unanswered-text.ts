// UNANSWERED-TEXT OWNER ALERT — the engine's half of Kingmaker's text watch (addons/ronin/text-watch.mjs). When a watched
// contact's text has waited with no reply from the owner, the watch flags the owner's CRM. With no Kingmaker desk key on
// the Mac, it comes here: the engine calls the CRM's owner_alert_unanswered_text on /mcp/solomon through the vault-sealed
// ronin-crm connection (the master key or a Solomon token). The CRM alerts the OWNER only (an owner call, or an urgent
// push) — ronininc-crm #346.
//
//   SHAPE   { from_name, contact_id?, received_at (integer ms), channel: imessage|sms|whatsapp|instagram }. Nothing
//           else is forwarded: never the text, never a preview, never a handle.
//   ONCE    the CRM dedupes on contact_id (or from_name) + received_at, so a resend after a crash is the same alert.
//   NEVER   contacts the person who texted. This file calls exactly one CRM tool, owner_alert_unanswered_text.

import { resolveRoninCrm, roninCrmOwnerTenant } from './ronin-crm-mcp.js';

export const UNANSWERED_TEXT_CHANNELS = ['imessage', 'sms', 'whatsapp', 'instagram'] as const;
export type UnansweredTextChannel = typeof UNANSWERED_TEXT_CHANNELS[number];
export const UNANSWERED_TEXT_TOOL = 'owner_alert_unanswered_text';

export interface UnansweredTextFlag { from_name: string; contact_id?: string; received_at: number; channel: UnansweredTextChannel }
export type UnansweredTextOutcome =
  | { ok: true; id: string | null; deduplicated: boolean; delivery: string | null; call_id: string | null; push: unknown }
  | { ok: false; error: string; status: number };

/** The exact flag the CRM takes, or the reason it is refused. Extra fields (a preview, the text, a handle) are dropped. */
export function parseUnansweredTextFlag(body: unknown): UnansweredTextFlag | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const fromName = String(b.from_name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!fromName) return { error: 'from_name is required (1-80 characters).' };
  const channel = String(b.channel ?? '');
  if (!(UNANSWERED_TEXT_CHANNELS as readonly string[]).includes(channel)) return { error: 'channel must be imessage, sms, whatsapp, or instagram.' };
  const received = Number(b.received_at);
  if (!Number.isInteger(received) || received < 1e12 || received > 1e14) return { error: 'received_at must be an integer millisecond timestamp.' };
  const flag: UnansweredTextFlag = { from_name: fromName, received_at: received, channel: channel as UnansweredTextChannel };
  if (b.contact_id != null && b.contact_id !== '') {
    if (typeof b.contact_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(b.contact_id)) return { error: 'contact_id must be 1-80 letters, digits, or _ . : -.' };
    flag.contact_id = b.contact_id;
  }
  return flag;
}

/** Send one flag to the owner's CRM over the ronin-crm connection. */
export async function raiseUnansweredTextAlert(body: unknown, env: NodeJS.ProcessEnv = process.env): Promise<UnansweredTextOutcome> {
  const flag = parseUnansweredTextFlag(body);
  if ('error' in flag) return { ok: false, error: flag.error, status: 400 };
  const crm = resolveRoninCrm(roninCrmOwnerTenant(env), env);
  if (!crm) return { ok: false, error: 'NO_CRM_KEY', status: 409 };
  try {
    const r = await crm.callTool<Record<string, unknown>>(UNANSWERED_TEXT_TOOL, { ...flag });
    return {
      ok: true,
      id: typeof r?.id === 'string' ? r.id : null,
      deduplicated: r?.deduplicated === true,
      delivery: typeof r?.delivery === 'string' ? r.delivery : null,
      call_id: typeof r?.call_id === 'string' ? r.call_id : null,
      push: r?.push ?? null,
    };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 200);
    return { ok: false, error: message, status: 502 };
  }
}
