// Folds the governed frontier alley-oop into a conversation turn. When a research question comes
// through /turn AND an external brain (API key) is attached AND the operator consented AND it's a
// typed/console turn (not voice — the multi-round alley-oop is too slow for a spoken reply), Solomon
// ALSO runs the grounded frontier research and returns its outcome (the accept/reject source trail)
// alongside the turn's normal answer. Fail-soft in every branch: any gate miss or error simply means
// "no frontier this turn" and the turn's own answer stands — never a regression.

import { resolveClaudeCodeAuth, type ClaudeCodeAuth } from './claude-code-runtime.js';
import { defaultFrontierResearchDeps, runFrontierResearch, type FrontierResearchDeps } from './frontier-research-runtime.js';
import { frontierEgressConsentStatus } from '../runtime/frontier-egress-consent.js';
import { publishTurnEvent } from '../runtime/turn-feed.js';
import { logger } from '../utils/logging.js';
import type { GroundedFrontierOutcome } from './grounded-frontier-controller.js';

export interface FrontierTurnInput {
  question: string;
  tenantId?: string;
  /** The conversation id — round-events stream to its live turn feed when present. */
  conversationId?: string;
  /** Was this turn answered as an internet-grounded research question? */
  isResearch: boolean;
  mode?: string;
}

export interface FrontierTurnOverrides {
  resolveAuth?: () => ClaudeCodeAuth;
  consentStatus?: (input: { tenantId?: string; connectorId: string }) => { enforced: boolean; granted: boolean };
  makeDeps?: (auth: ClaudeCodeAuth) => FrontierResearchDeps;
  run?: (args: Parameters<typeof runFrontierResearch>[0], deps: FrontierResearchDeps) => Promise<GroundedFrontierOutcome>;
}

/**
 * Returns the grounded frontier outcome for this turn, or null when the frontier alley-oop does not
 * apply (not a research question, a voice turn, no attached brain, no consent) or fails for any
 * reason. Overrides make every gate + the run injectable for hermetic testing.
 */
export async function maybeRunFrontierResearchTurn(
  input: FrontierTurnInput,
  overrides: FrontierTurnOverrides = {},
): Promise<GroundedFrontierOutcome | null> {
  try {
    if (!input.isResearch) return null;
    if (input.mode === 'voice') return null; // latency: the multi-round alley-oop is for typed turns

    const auth = (overrides.resolveAuth ?? (() => resolveClaudeCodeAuth()))();
    if (auth.source === 'none' || !auth.token) return null; // no brain attached (API key OR subscription OAuth)

    const consentStatus = overrides.consentStatus ?? ((i) => frontierEgressConsentStatus(i));
    const consent = consentStatus({ tenantId: input.tenantId, connectorId: 'anthropic' });
    if (consent.enforced && !consent.granted) return null; // no operator consent to reach the brain

    const makeDeps = overrides.makeDeps ?? defaultFrontierResearchDeps;
    const deps = makeDeps(auth);
    const run = overrides.run ?? runFrontierResearch;

    // Live feed: stream each round / accepted / rejected / converge to the conversation's turn feed.
    const conversationId = input.conversationId;
    const onEvent = conversationId
      ? (event: { phase: string; detail: string; meta?: Record<string, unknown> }): void => {
          publishTurnEvent(conversationId, event.phase === 'drift' ? 'failed' : 'executed', event.detail, {
            engine: 'frontier',
            tenantId: input.tenantId,
            meta: { frontierPhase: event.phase, ...(event.meta ?? {}) },
          });
        }
      : undefined;

    return await run(
      { question: input.question, tenantId: input.tenantId, connectorId: 'anthropic', confidenceThreshold: 0.75, maxRounds: 2, minAcceptedSources: 2, onEvent },
      deps,
    );
  } catch (error) {
    // Fail-soft: the turn's own answer already stands; frontier research is a bonus lane.
    logger.warn('frontier-research-turn', 'frontier research skipped for this turn', { message: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
