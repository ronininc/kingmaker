// EVERY PERMISSION HAS A BUTTON. Whatever is waiting for the owner's word shows as one card in the Kingmaker bar, with a
// Yes and a No; the same question can be answered aloud. One card shows at a time and the rest wait their turn. A button
// names the exact question it answers, so a late click can never approve a different one. Only the bar's own control
// lines reach answer(): `kingmaker say`, MCP and other local programs do not.
/* eslint-disable no-control-regex */
export const oneLine = (value, max = 4000) => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, max);
const COMMAND = /^permission (yes|no|show) ([A-Za-z0-9_.:-]{1,120})$/;

export function createPermissionCards({ emit, show = () => {}, voice = () => true, now = Date.now, log = () => {} }) {
  const cards = new Map(); let shown = null;
  const next = () => {
    if (shown && cards.has(shown)) return;
    if (shown) { shown = null; emit({ approvalAskClose: 'permission' }); }
    const first = cards.values().next().value; if (!first) return;
    shown = first.id;
    emit({ approvalAsk: { kind: 'permission', title: first.title, body: first.body, sharedLabel: 'If you say yes: ', shared: 'this happens once, exactly as shown', neverLabel: voice() ? 'Or answer aloud: ' : 'Until you answer: ', never: voice() ? 'say yes or no' : 'nothing happens',
      yes: first.yes, no: first.no, see: 'Show it in the chat', yesCommand: `permission yes ${first.id}`, noCommand: `permission no ${first.id}`, seeCommand: `permission show ${first.id}` } });
  };
  const close = (id) => { const card = cards.get(id); if (!card) return false; clearTimeout(card.timer); cards.delete(id); next(); return true; };
  return {
    /** answer(kind) runs once, for 'yes' or 'no'. Opening the same id again changes nothing. */
    open({ id, title = 'Kingmaker needs your go-ahead', body, yes = 'Yes, go ahead', no = 'No', ttlMs = 120_000, answer }) {
      if (!COMMAND.test(`permission yes ${id}`) || typeof answer !== 'function') throw Error('PERMISSION_CARD_INVALID');
      if (cards.has(id)) return;
      const card = { id, title: oneLine(title, 120), body: oneLine(body), yes, no, answer, until: now() + ttlMs };
      card.timer = setTimeout(() => close(id), Math.min(ttlMs, 2 ** 31 - 1)); card.timer.unref?.();
      cards.set(id, card); next();
    },
    close,
    /** A control line from the bar → true when it was a card's. */
    async answer(line) {
      const m = COMMAND.exec(String(line).trim()); if (!m) return false;
      const card = cards.get(m[2]);
      if (!card || card.until <= now()) { close(m[2]); await show('That question is no longer waiting. Nothing was done.'); return true; }
      if (m[1] === 'show') { await show(`${card.title}\n${card.body}`); return true; }
      close(card.id); log('permission_button', { answer: m[1] }); await card.answer(m[1]); return true;
    },
    waiting: () => [...cards.keys()],
  };
}
