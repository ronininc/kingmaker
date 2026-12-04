// WP5 — audit rows for turn-level control-surface decisions (A4: never the raw transcript).
//
// The interceptor and the unverified-voice route policy each take a governance decision on a
// spoken or typed turn. Those decisions go into the tamper-evident ledger with the principal that
// was on the turn, a sha256 of the utterance and a masked preview of at most 80 characters —
// never the transcript itself. Auditing is best-effort here: a failed append is logged and the
// refusal still stands (a refusal never needs the ledger to be safe; a COMMIT does, and commits
// are the broker's, which treats an append failure as AUDIT_UNAVAILABLE).
import { appendLedger } from '../../../storage/ledger.js';
import { logger } from '../../../utils/logging.js';
import { transcriptSha256, type Principal } from '../contracts.js';

/** At most 80 chars; digits, e-mail addresses and long tokens are masked. */
export function maskPreview(text: string, max = 80): string {
  const masked = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\d/g, '#')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[token]');
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}

export function appendTurnDecisionLedger(input: {
  tenantId: string;
  userId: string;
  event: string;
  principal: Principal | null | undefined;
  utterance: string;
  conversationId?: string | null;
  status: string;
  reason: string;
  detail?: Record<string, unknown>;
}): void {
  try {
    appendLedger({
      tenantId: input.tenantId,
      userId: input.userId,
      recordType: 'ACTION',
      requestPayload: {
        kind: `control_surface.turn.${input.event}`,
        proposalId: null,
        approvalId: null,
        toolId: null,
        argsHash: null,
        tier: null,
        origin: 'turn-integration',
        principalKind: input.principal?.kind ?? 'none',
        principalReason: input.principal?.reason ?? 'no_attestation',
        decisionId: input.principal?.decisionId ?? null,
        transcriptSha256: transcriptSha256(input.utterance),
        preview: maskPreview(input.utterance),
        conversationId: input.conversationId ?? null,
        ...(input.detail ?? {}),
      },
      responsePayload: { status: input.status, reason: input.reason, verified: false },
    });
  } catch (error) {
    logger.warn('turn-integration', 'Turn decision ledger append failed; the refusal stands', { event: input.event, error: (error as Error)?.message });
  }
}
