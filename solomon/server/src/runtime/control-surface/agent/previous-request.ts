// What "give that to Claude" hands over: the operator's previous REQUEST in this conversation (live 2026-10-07: the
// hand-off became a web search because nothing knew what "that" was). The latest earlier turn that asked for
// something: not a yes/no, not another hand-off, not a refinement like "in the chat I already have open".

import { getGovernanceStorage } from '../../../storage/db.js';
import { isAffirmation } from '../../pending-production.js';
import { parseHandOff } from './grammar-planner.js';

const REFINEMENT = /^(?:in|into|on)\s+the\s+(?:chat|conversation|window|thread)\b|^(?:please|thanks|thank you|ok(?:ay)?|no|nope|cancel|never ?mind)\b/i;

/** Pure: does this earlier utterance count as a request that can be handed over? */
export function isHandableRequest(text: string): boolean {
  const t = String(text ?? '').trim().replace(/[.!]+$/, '');
  if (t.split(/\s+/).filter(Boolean).length < 3) return false;
  if (isAffirmation(t) || REFINEMENT.test(t) || parseHandOff(t)) return false;
  return true;
}

/** The previous request in this conversation (newest first, at most the last 8 turns), or null. */
export function previousUserRequest(tenantId: string, conversationId: string | null | undefined, current: string): string | null {
  if (!conversationId) return null;
  try {
    const rows = getGovernanceStorage().read('agent.previousRequest', (db) => db.prepare(
      'SELECT userText FROM conversation_turns WHERE tenantId = ? AND conversationId = ? ORDER BY timestamp DESC LIMIT 8',
    ).all(tenantId, conversationId) as Array<{ userText?: string }>);
    for (const row of rows) {
      const text = String(row.userText ?? '').trim();
      if (text && text !== String(current ?? '').trim() && isHandableRequest(text)) return text;
    }
  } catch { /* no history: the agent asks */ }
  return null;
}
