import { Router, type Request, type Response } from 'express';
import { verifyAnswerGrounding, groundingDisclosure } from '../guardrails/answer-grounding.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { resolveAssistantIdentity } from '../runtime/assistant-identity.js';

export const guardrailsRouter = Router();

/**
 * POST /api/guardrails/verify-spoken
 *
 * The anti-hallucination rail for the SPOKEN surface.
 *
 * HISTORICALLY, voice was the one place a claim could reach the operator without passing the rail:
 * the desktop composed its spoken reply locally (buildSpokenReply → ollamaReply) and OVERWROTE the
 * governed narration, so the synthesized text was never the text the output guardrail cleared — the
 * ledger recorded CANONICAL_OUTPUT=ALLOW for one string while a different string was read aloud.
 *
 * THAT DIVERGENCE IS CLOSED. The desktop now sets narrationPlan[0].text to the SAME evaluatedAnswer
 * it displays, so spoken and shown are one string, and buildSpokenReply/ollamaReply have no callers
 * left. This rail is what clears that string before it is spoken.
 *
 * The desktop already holds the evidence for the turn (it arrives on the governed response), so the
 * missing piece was somewhere to CHECK against it. Exposed as a route rather than duplicated into
 * desktop/*.mjs deliberately: a second copy of the rule is a second thing to drift, and this rule
 * is the one that decides whether Solomon may assert something out loud.
 *
 * Read-only, deterministic, no side effects — it computes and returns a verdict. What to do about
 * an ungrounded reply (speak the governed text instead, add a caveat, stay silent) is the caller's
 * decision, exactly as it is for the typed path.
 */
guardrailsRouter.post('/verify-spoken', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const spokenText = typeof body.text === 'string' ? body.text : '';
    const sources = Array.isArray(body.sources)
      ? (body.sources as Array<Record<string, unknown>>).map((s) => ({
        label: typeof s?.label === 'string' ? s.label : '',
        value: typeof s?.value === 'string' ? s.value : '',
        detail: typeof s?.detail === 'string' ? s.detail : '',
        state: typeof s?.state === 'string' ? s.state : 'UNVERIFIED',
      }))
      : [];

    const operatorText = typeof body.operatorText === 'string' ? body.operatorText.slice(0, 2000) : null;
    // The assistant saying its OWN current name (the custom wake word, or a CRM's leased name) is
    // self-reference, never a claim a source must back. Resolved here, on the server, so the rule
    // follows a rename or a lease without the desktop having to know either.
    let selfNames: string[] = [];
    try { selfNames = [resolveAssistantIdentity().name]; } catch { /* the built-in self-names still apply */ }
    const report = verifyAnswerGrounding(spokenText, sources, { operatorText, selfNames });
    return res.json({
      ok: true,
      data: {
        ...report,
        disclosure: groundingDisclosure(report),
        // The caller's decision aid: false when this text asserts specifics nothing verified backs.
        //
        // NOT_APPLICABLE counts as safe, and that is deliberate rather than an oversight: it means
        // the text asserts NO checkable specific, so there is nothing that could be fabricated.
        // Treating "asserts nothing" as unsafe would silence every ordinary conversational reply
        // ("I'm researching that now") and make the rail unusable on the voice path.
        safeToAssert: report.verdict === 'GROUNDED' || report.verdict === 'NOT_APPLICABLE',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
