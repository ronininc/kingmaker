// WHATSAPP WEB DOM CONTRACT — every selector, parser and page-drive for the WhatsApp channel
// lives HERE and only here ([[tss-comms-autopilot-vision]]). WhatsApp Web's class names are
// obfuscated and drift with every release, so this module bets ONLY on the long-standing
// structural anchors (ids, roles, aria-labels, data-icon glyphs, title attributes) and makes
// every extraction FAIL CLOSED: anything not found is a NAMED state
// ('WHATSAPP_DOM_DRIFT: <what was not found>'), never a silent zero.
//
// Split of responsibilities:
//   • WHATSAPP_SELECTORS — the one selector block (aria/role/id preferred, commented).
//   • extractChatRowsFromHtml + parseUnreadChatRows — PURE functions over the chat-list
//     pane's HTML, so the whole parsing lane is fixture-testable with no browser.
//   • whatsappPageAuthenticated / readWhatsappChatListHtml / sendWhatsappMessage — the only
//     three touches of a live Playwright page (read-only, read-only, and the governed send).

export const WHATSAPP_SELECTORS = {
  // ── Authentication ────────────────────────────────────────────────────────────
  // The QR pairing block wraps its canvas in a div carrying the pairing token in data-ref
  // (structural, not localized — aria labels on the canvas ARE localized, so we avoid them).
  qrContainer: 'div[data-ref]',
  qrCanvas: 'div[data-ref] canvas',
  // The scrollable chat-list pane. This id has been stable for years and only exists once
  // the operator is signed in — its presence (with no QR canvas) IS the signed-in signal.
  chatListPane: '#pane-side',
  // ── Chat list ─────────────────────────────────────────────────────────────────
  chatListGrid: 'div[role="grid"]',        // the list announces itself as a grid
  chatRow: 'div[role="listitem"]',         // one chat per listitem (older builds: role="row")
  chatRowLegacy: 'div[role="row"]',
  chatTitle: 'span[title]',                // the chat-name span carries the FULL name in title=
  unreadBadge: 'span[aria-label*="unread" i]',   // "N unread messages" badge
  groupAvatarIcon: 'span[data-icon="default-group"]', // photo-less groups show this glyph
  // ── Conversation view ─────────────────────────────────────────────────────────
  conversationHeaderTitle: 'header span[title]', // the open chat's name in the header
  searchBox: 'div[contenteditable="true"][data-tab="3"]', // chat search (data-tab=3, long-standing)
  composer: 'footer div[contenteditable="true"]',         // the message composer in the footer
  // Outgoing bubbles: the container class fragment "message-out" and the data-id prefix
  // "true_" (fromMe) have both survived years of reskins — we verify a send against BOTH.
  outgoingMessage: 'div[class*="message-out"]',
  outgoingMessageById: 'div[data-id^="true_"]',
} as const;

export interface RawWhatsappChatRow {
  title: string | null;      // chat name (first titled span in the row)
  preview: string | null;    // last-message preview (second titled span, else first dir="ltr" span)
  unreadLabel: string | null; // the unread badge's aria-label, when present
  hasGroupIcon: boolean;     // default-group avatar glyph seen in the row
}

export interface WhatsappUnreadChat {
  title: string;
  preview: string;
  unreadCount: number;
  isGroup: boolean;
  sender: string | null;     // group rows prefix the preview with "Sender: …"
}

// Minimal entity decode for attribute values ripped out of raw HTML. &amp; decoded LAST so
// double-encoded text is not double-decoded.
function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Pure page-state classifier over captured HTML (fixture-testable auth truth). */
export function whatsappHtmlAuthState(html: string): 'AUTHENTICATED' | 'QR_SCREEN' | 'UNKNOWN' {
  if (/id="pane-side"/.test(html)) return 'AUTHENTICATED';
  if (/data-ref=/.test(html) && /<canvas/i.test(html)) return 'QR_SCREEN';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function whatsappAuthFromFlags(flags: { qrCanvas: boolean; chatPane: boolean }): boolean {
  return flags.chatPane && !flags.qrCanvas;
}

/**
 * DEEP authentication check on the live page. WhatsApp Web sits at web.whatsapp.com for BOTH
 * the QR screen and the signed-in app, so the URL can never distinguish them — this looks for
 * the chat-list pane and the absence of the QR canvas. Fails closed (false) on any error.
 */
export async function whatsappPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { qrCanvas: string; chatListPane: string }) => {
        const g: any = globalThis as any; // runs in the BROWSER; reach DOM via globalThis so server-side tsc (no DOM lib) is happy
        return {
          qrCanvas: Boolean(g.document.querySelector(sel.qrCanvas)),
          chatPane: Boolean(g.document.querySelector(sel.chatListPane)),
        };
      },
      { qrCanvas: WHATSAPP_SELECTORS.qrCanvas, chatListPane: WHATSAPP_SELECTORS.chatListPane },
    );
    return whatsappAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the chat-list pane's outerHTML ('' when absent — caller names the drift). */
export async function readWhatsappChatListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      const el = g.document.querySelector(sel);
      return el ? String(el.outerHTML) : '';
    }, WHATSAPP_SELECTORS.chatListPane);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE chat-row extraction from the chat-list pane's HTML (the pane's own outerHTML or a full
 * page). This is the single parsing lane — the live watcher AND the fixture probes both feed
 * HTML through here, so what the fixtures prove is exactly what production runs. Fails closed:
 * a missing pane or zero rows is a named WHATSAPP_DOM_DRIFT, never an empty success.
 */
export function extractChatRowsFromHtml(html: string): { rows: RawWhatsappChatRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['WHATSAPP_DOM_DRIFT: empty chat-list HTML — the #pane-side pane was not captured (page still loading, signed out, or the pane id drifted)'] };
  }
  const paneIdx = html.search(/id="pane-side"/);
  if (paneIdx < 0) {
    return { rows: [], drift: ['WHATSAPP_DOM_DRIFT: chat-list pane (#pane-side) not found in the page HTML'] };
  }
  const pane = html.slice(paneIdx);
  const chunks = pane.split(/role="listitem"|role="row"/).slice(1);
  if (chunks.length === 0) {
    return { rows: [], drift: ['WHATSAPP_DOM_DRIFT: no chat rows (role="listitem"/"row") under the chat-list pane'] };
  }
  const rows: RawWhatsappChatRow[] = [];
  for (const chunk of chunks) {
    const titles = [...chunk.matchAll(/<span[^>]*\btitle="([^"]*)"/g)].map((m) => decodeEntities(m[1] ?? ''));
    const unread = /aria-label="([^"]*unread[^"]*)"/i.exec(chunk);
    const hasGroupIcon = /data-icon="default-group"/.test(chunk);
    let preview: string | null = titles.length >= 2 ? (titles[1] ?? null) : null;
    if (preview === null) {
      const ltr = /<span[^>]*\bdir="ltr"[^>]*>([^<]+)</.exec(chunk);
      preview = ltr ? decodeEntities(ltr[1] ?? '').trim() : null;
    }
    rows.push({
      title: titles.length > 0 && (titles[0] ?? '').trim() ? (titles[0] ?? '').trim() : null,
      preview,
      unreadLabel: unread ? decodeEntities(unread[1] ?? '') : null,
      hasGroupIcon,
    });
  }
  return { rows, drift: [] };
}

/**
 * PURE normalization: keep only rows with an unread badge, classify group vs 1:1, split the
 * group sender out of the preview. Group detection uses the explicit default-group glyph OR
 * the "Sender: message" preview prefix WhatsApp puts on group rows — an INBOUND 1:1 preview
 * carries no sender prefix, so a literal 1:1 message like "reminder: milk" is the known
 * (accepted, commented) ambiguity. A badged row with no readable title is DRIFT, not a skip.
 */
export function parseUnreadChatRows(rows: RawWhatsappChatRow[]): { chats: WhatsappUnreadChat[]; drift: string[] } {
  const chats: WhatsappUnreadChat[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unreadLabel) continue; // read chat — not the watcher's business
    if (!row.title) {
      drift.push('WHATSAPP_DOM_DRIFT: an unread chat row has no title span (the chat-name markup drifted); that chat was skipped');
      continue;
    }
    const countMatch = /(\d+)/.exec(row.unreadLabel);
    const unreadCount = countMatch ? Math.max(1, Number(countMatch[1])) : 1;
    const preview = (row.preview ?? '').trim();
    const senderMatch = /^([^:\n]{1,60}):\s+(.+)$/.exec(preview);
    const senderName = senderMatch ? (senderMatch[1] ?? '').trim() : '';
    const isGroup = row.hasGroupIcon || (senderMatch !== null && senderName.toLowerCase() !== 'you');
    chats.push({
      title: row.title,
      preview,
      unreadCount,
      isGroup,
      sender: isGroup && senderMatch ? senderName : null,
    });
  }
  return { chats, drift };
}

// CSS attribute-value literal for a user-supplied string (chat titles contain quotes/emoji).
function cssAttrValue(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/**
 * THE GOVERNED SEND — drive ONE message into a chat (1:1 or GROUP — WhatsApp Web posts into
 * groups exactly like 1:1 chats, which is why this channel is where "reply in the group:
 * it's being handled" first becomes real). Only ever called through driveGovernedWrite, i.e.
 * behind the operator's explicit release. Steps: open the chat by title (direct row first,
 * search fallback for rows scrolled out of the virtualized list) → confirm the conversation
 * header shows that title → type into the composer → Enter → VERIFY the outgoing bubble
 * containing the text appears. Every miss fails closed with the exact drift named; ok:true
 * is only returned after the bubble is seen.
 */
export async function sendWhatsappMessage(page: unknown, chatTitle: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const S = WHATSAPP_SELECTORS;
  const title = String(chatTitle ?? '').trim();
  const text = String(message ?? '').trim();
  if (!title) return { ok: false, reason: 'WHATSAPP_SEND_INVALID: no chat title given; nothing was sent.' };
  if (!text) return { ok: false, reason: 'WHATSAPP_SEND_INVALID: an empty message was refused; nothing was sent.' };
  try {
    const rowSelector = `${S.chatListPane} span[title=${cssAttrValue(title)}]`;
    let row = p.locator(rowSelector).first();
    if (!(await row.count().catch(() => 0))) {
      // Virtualized list — the chat may be scrolled out. Search for it by title, then retry.
      const search = p.locator(S.searchBox).first();
      if (await search.count().catch(() => 0)) {
        await search.click({ timeout: 5_000 }).catch(() => undefined);
        await search.fill(title).catch(() => undefined);
        await p.waitForTimeout?.(1_500);
        row = p.locator(rowSelector).first();
      }
    }
    if (!(await row.count().catch(() => 0))) {
      return { ok: false, reason: `WHATSAPP_DOM_DRIFT: no chat titled "${title}" found in the chat list (even after searching) — the title may have changed or the list markup drifted; nothing was sent.` };
    }
    await row.click({ timeout: 8_000 });
    const header = p.locator(`${S.conversationHeaderTitle.replace('span[title]', `span[title=${cssAttrValue(title)}]`)}`).first();
    await header.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
    if (!(await header.count().catch(() => 0))) {
      return { ok: false, reason: `WHATSAPP_DOM_DRIFT: the conversation header never showed "${title}" after opening the chat; nothing was sent.` };
    }
    const composer = p.locator(S.composer).last();
    if (!(await composer.count().catch(() => 0))) {
      return { ok: false, reason: 'WHATSAPP_DOM_DRIFT: message composer (footer contenteditable) not found; nothing was sent.' };
    }
    await composer.click({ timeout: 5_000 });
    try { await composer.fill(text); } catch { await p.keyboard.type(text); }
    await p.keyboard.press('Enter');
    // VERIFY the send landed — an exit path is never trusted; the bubble must appear.
    const snippet = text.slice(0, 60);
    const appeared = await p.locator(S.outgoingMessage).filter({ hasText: snippet }).last()
      .waitFor({ state: 'visible', timeout: 12_000 }).then(() => true).catch(() => false);
    if (!appeared) {
      const byId = await p.locator(S.outgoingMessageById).filter({ hasText: snippet }).last().count().catch(() => 0);
      if (!byId) {
        return { ok: false, reason: 'WHATSAPP_SEND_UNVERIFIED: no outgoing message bubble containing the draft appeared — the send is NOT confirmed; check the chat in the portal window before retrying.' };
      }
    }
    return { ok: true, landedUrl: String(p.url()) };
  } catch (error) {
    return { ok: false, reason: `WHATSAPP_SEND_FAILED: ${(error as Error).message.slice(0, 200)}; the send is not confirmed.` };
  }
}
