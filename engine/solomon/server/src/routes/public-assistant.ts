import { Router, type Request, type Response } from 'express';
import {
  answerPublicQuestion,
  toPublicProduct,
  RONIN_PUBLIC_KNOWLEDGE,
  RONIN_CONTACT_LINE,
  type PublicProduct,
} from '../runtime/public-assistant.js';

// PUBLIC ASSISTANT ROUTE — the website chatbot's only endpoint.
//
// Deliberately unauthenticated: it is for anonymous website visitors. Safety
// comes from the assistant having NO capability, not from a login. It cannot
// reach an engine, a connector, tenant data or an execution path, and the
// catalogue it sees has already had cost, margin and supplier stripped out.
//
// Rate limited per IP so the endpoint cannot be used as a free compute tap.

export const publicAssistantRouter = Router();

interface RateRecord { windowStartedAt: number; count: number }
const rateLimits = new Map<string, RateRecord>();
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;

function rateLimited(key: string, now: number): boolean {
  const existing = rateLimits.get(key);
  const record = !existing || now - existing.windowStartedAt >= WINDOW_MS
    ? { windowStartedAt: now, count: 0 }
    : existing;
  record.count += 1;
  rateLimits.set(key, record);
  if (rateLimits.size > 5_000) {
    for (const [k, v] of rateLimits) if (now - v.windowStartedAt >= WINDOW_MS) rateLimits.delete(k);
  }
  return record.count > MAX_PER_WINDOW;
}

/**
 * The catalogue the assistant may recommend from. Populated by the storefront
 * build; every entry passes through toPublicProduct(), which is where supplier
 * cost, margin and sourcing are dropped. Nothing else may write to this.
 */
let publicCatalogue: PublicProduct[] = [];

export function setPublicCatalogue(products: Array<Parameters<typeof toPublicProduct>[0]>): void {
  publicCatalogue = products.map(toPublicProduct);
}

publicAssistantRouter.post('/ask', (req: Request, res: Response) => {
  const now = Date.now();
  const client = String(req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  if (rateLimited(client, now)) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many questions in a short time. Try again shortly.' });
  }

  const question = String(req.body?.question ?? '');
  const answer = answerPublicQuestion(question, {
    knowledge: RONIN_PUBLIC_KNOWLEDGE,
    contactLine: RONIN_CONTACT_LINE,
    products: publicCatalogue,
  });

  // Only the assistant's own fields are returned. No runtime state, no versions,
  // no internal identifiers — the response shape itself leaks nothing.
  return res.json({
    ok: true,
    data: {
      kind: answer.kind,
      text: answer.text,
      actionTaken: answer.actionTaken,
      suggestions: answer.suggestions ?? [],
      recommendations: answer.recommendations ?? [],
    },
  });
});
