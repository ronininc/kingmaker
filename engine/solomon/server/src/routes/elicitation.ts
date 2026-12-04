// ELICITATION ROUTE — the conversation that gathers what a build needs, and the
// console that shows it happening.
//
// Holds one session per voice session, persisted so an interview survives the
// process. Everything governed lives in the runtime modules; this is the seam the
// desktop speaks to.
//
// THE BARGE-IN CONTRACT. The desktop already stops narration synchronously when
// the operator interrupts and starts a new turn tagged 'barge_in'. That turn
// arrives here with correction: true, and is applied to the WHOLE session goal
// rather than answering the question that was pending — because interrupting
// means "you have this wrong", and the wrong premise has been shaping every
// question since it was set.
//
// ── EVERY RESPONSE CARRIES THE EVIDENCE ──────────────────────────────────────
//
// Not just the sentence I will say. The operator watches the project change
// as they speak, so the projection goes out with every turn — a value appearing on
// a card is the feedback that their words landed, and it arrives at the same
// moment as the reply rather than on a refresh.
//
// ── AND THE CONSOLE IS AN EQUAL ENTRY POINT ──────────────────────────────────
//
// /mutate is not a lesser path for people who would rather type. It reaches the
// same applyProjectMutation the voice reaches, which is why an edit made on the
// screen cancels the question I was about to ask about that slot.

import { Router, type Request, type Response } from 'express';
import {
  detectElicitationIntent, startElicitation, answerCurrent, applyCorrection,
  type ElicitationSession,
} from '../runtime/elicitation-session.js';
import { applyProjectMutation, mutationRemark } from '../runtime/project-mutation.js';
import { sessionAsEvidence, resumeRemark } from '../runtime/session-evidence.js';
import { saveSession, getSession, discardSession, recentSessions } from '../runtime/session-store.js';
import { openPane, pushFrame, settlePane, branchInquiry, getPane, paneVisibleTo, paneForViewer, wallForViewer, childPanesForViewer } from '../runtime/evidence-feed.js';
import { expireAbandonedWorkflows } from '../runtime/workflow-lease.js';
import { runInquiry } from '../runtime/inquiry-engine.js';
import { boundViewerTenantIdOrNull, requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { isExplicitActivationCommand } from '../runtime/route-dispatch.js';
import { evidenceWallEventsRouter } from './evidence-wall-events.js';

/**
 * BUILD FIRST (operator decision 2026-09-27). A complete imperative build command ("make me a website
 * for a taco shop called Taco Loco", "design a logo for Ronin Inc") is NOT held behind an interview:
 * it goes to the governed turn, which STARTS the build on the local engine — unknown facts as marked
 * placeholders, never invented — and asks the open questions alongside the work. This lane then says
 * `handled:false` so the caller routes the words to that turn instead of speaking a question wall.
 * A declaration with nothing yet to build ("we're building a website today") still opens the
 * interview here, with the same no-wall opening.
 */
export function isBuildStartCommand(said: string): boolean {
  return Boolean(detectElicitationIntent(said)) && isExplicitActivationCommand(said);
}

export const elicitationRouter = Router();
elicitationRouter.use('/wall', evidenceWallEventsRouter);

/**
 * Monotonic, rather than Date.now(), so two questions asked in the same
 * millisecond get distinct panes instead of one silently overwriting the other.
 */
let inquirySeq = 0;

/** Live sessions. The store behind it is what makes them outlive the process. */
const sessions = new Map<string, ElicitationSession>();

export function getElicitationSession(id: string): ElicitationSession | undefined {
  return sessions.get(id);
}
export function clearElicitationSessions(): void { sessions.clear(); }

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * WHO IS LOOKING AT THE WALL — resolved by the server, never taken from ?tenantId alone. An authenticated
 * request is its account's tenant; a local guest is the local owner's tenant; a caller naming a tenant it is
 * not bound to is nobody (null) and sees only shared panes, with every tenant's own payload withheld. Same
 * authority as the tenant-wide turn feed (/api/conversation/feed).
 */
function wallViewer(req: Request, res: Response, includeBody = false): string | null {
  return boundViewerTenantIdOrNull(req, res, { includeQuery: true, includeBody, guestTenantId: LOCAL_PRIMARY_TENANT });
}

/**
 * Put the project on the wall, and keep it there.
 *
 * The PROJECT pane is long-lived rather than one-per-turn: it is the thing being
 * worked on, so it stays open and accumulates frames as parameters move. Opening
 * a fresh pane every turn would turn a control surface into a chat log.
 */
function projectPaneId(sessionId: string): string { return `project:${sessionId}`; }

function publishProject(session: ElicitationSession, frame: string): ReturnType<typeof sessionAsEvidence> {
  const evidence = sessionAsEvidence(session);
  const paneId = projectPaneId(session.sessionId);
  if (!getPane(paneId)) {
    openPane({ paneId, kind: 'PROJECT', title: evidence.headline, sessionId: session.sessionId });
  }
  pushFrame(paneId, frame, { evidence });
  if (evidence.readyToBuild) settlePane(paneId, 'DONE', 'Everything needed is present.');
  return evidence;
}

/** Restore a persisted interview into memory. */
function restore(sessionId: string): { session: ElicitationSession; ageMs: number } | null {
  const stored = getSession(sessionId);
  if (!stored) return null;
  const { startedAt, touchedAt, researchedAt, ...session } = stored;
  sessions.set(sessionId, session);
  return { session, ageMs: Math.max(0, Date.now() - Date.parse(touchedAt)) };
}

elicitationRouter.post('/turn', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = text(body.sessionId) || 'default';
    const said = text(body.text);
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const userId = text(body.userId) || 'operator';
    const isCorrection = body.correction === true;
    if (!said) return res.json({ ok: true, data: { handled: false, reason: 'Nothing was said.' } });

    // In memory, or brought back from disk. A restored session is announced —
    // briefly, because the detail is already on the wall.
    let existing = sessions.get(sessionId);
    let resumed: string | undefined;
    if (!existing) {
      const back = restore(sessionId);
      if (back) {
        existing = back.session;
        const evidence = publishProject(existing, 'Picked this back up.');
        resumed = resumeRemark(evidence, back.ageMs);
      }
    }

    // AN INTERRUPT ON A LIVE SESSION IS ALWAYS A CORRECTION, even if the words
    // would otherwise parse as a new build intent. The operator cut Solomon off;
    // treating that as "start over" would discard everything they already gave.
    if (existing && isCorrection) {
      const result = await applyCorrection(existing, said, { tenantId, userId });
      saveSession(existing);
      const evidence = publishProject(existing, `Goal changed: ${existing.goal}`);
      return res.json({ ok: true, data: { handled: true, mode: 'correction', ...result, goal: existing.goal, evidence, resumed } });
    }

    // A NEW complete build command replaces a stale interview rather than being filed as the answer
    // to whatever question that interview last asked. The build runs on the governed turn.
    if (existing && isBuildStartCommand(said)) {
      sessions.delete(sessionId);
      discardSession(sessionId);
      return res.json({ ok: true, data: { handled: false, buildStarts: true, reason: 'A complete build command starts building on the governed turn; the open questions are asked alongside the work.' } });
    }

    if (existing) {
      const result = answerCurrent(existing, said);
      saveSession(existing);
      const evidence = publishProject(existing, `Answered: ${said.slice(0, 80)}`);
      return res.json({ ok: true, data: { handled: true, mode: 'answer', ...result, goal: existing.goal, evidence, resumed } });
    }

    const intent = detectElicitationIntent(said);
    if (!intent) {
      // Not a build request — the caller should route this as an ordinary
      // question. Saying so explicitly beats returning something answer-shaped.
      return res.json({ ok: true, data: { handled: false, reason: 'Not a build intent; handle as a normal question.' } });
    }
    if (isBuildStartCommand(said)) {
      return res.json({ ok: true, data: { handled: false, buildStarts: true, reason: 'A complete build command starts building on the governed turn; the open questions are asked alongside the work.' } });
    }

    const { session, opening } = await startElicitation({
      sessionId, intent, tenantId, userId,
      forWhom: text(body.forWhom) || undefined,
      connected: (body.connected as Record<string, string>) ?? undefined,
    });
    sessions.set(sessionId, session);
    saveSession(session);
    const evidence = publishProject(session, `Started: ${session.goal}`);
    return res.json({ ok: true, data: { handled: true, mode: 'started', ...opening, goal: session.goal, deliverable: session.deliverable, evidence } });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error instanceof Error ? error.message : 'elicitation failed' });
  }
});

/**
 * THE CONSOLE CHANGED A PARAMETER.
 *
 * Same lane as the voice, so this cannot drift from what speaking does — and the
 * pending question is cancelled when the operator answers it by hand, because
 * asking for something just handed over is the clearest possible sign that a
 * system's screen and its voice are not the same system.
 */
elicitationRouter.post('/session/:sessionId/mutate', (req: Request, res: Response) => {
  const sessionId = String(req.params.sessionId);
  const session = sessions.get(sessionId) ?? restore(sessionId)?.session;
  if (!session) return res.status(404).json({ ok: false, message: 'No session.' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = applyProjectMutation(session, {
    slotId: text(body.slotId),
    // '' is meaningful — it clears the slot — so an absent value and an empty
    // one must not be conflated here.
    value: typeof body.value === 'string' ? body.value : '',
    origin: 'CONSOLE',
  });

  if (!result.applied) {
    return res.json({ ok: true, data: { applied: false, reason: result.reason, evidence: sessionAsEvidence(session) } });
  }

  saveSession(session);
  const evidence = publishProject(session, `You changed ${result.record!.slotId} on the console.`);
  return res.json({
    ok: true,
    data: {
      applied: true,
      say: mutationRemark(result.record!),
      answeredPending: result.answeredPending,
      record: result.record,
      evidence,
    },
  });
});

/**
 * A QUESTION ABOUT SOMETHING ON THE WALL.
 *
 * Opens its own pane, STARTS THE WORK, and returns immediately without awaiting
 * it. The response carries a pane id rather than an answer, and the answer
 * arrives on that pane as frames.
 *
 * The un-awaited call is the contract, not an optimisation. Awaiting it here
 * would make the operator's question block their own request, and a render they
 * asked about would be competing with the question for the same turn — the exact
 * "you must be idle before I will answer" behaviour that makes people save their
 * questions until after the work is finished, which is too late to change it.
 */
elicitationRouter.post('/inquire', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
  const parentPaneId = text(body.paneId);
  const question = text(body.question);
  if (!parentPaneId || !question) {
    return res.status(400).json({ ok: false, message: 'Need a paneId and a question.' });
  }
  // Asking about a pane reads its frames and quotes its title, so it needs the same visibility as reading it.
  const parent = getPane(parentPaneId);
  if (parent && !paneVisibleTo(parent, wallViewer(req, res, true))) {
    return res.status(404).json({ ok: false, message: 'That pane is no longer on the wall, so there is nothing to ask about.' });
  }
  const paneId = `inquiry:${parentPaneId}:${inquirySeq += 1}`;
  const { pane, reason } = branchInquiry({ paneId, parentPaneId, question, sessionId: text(body.sessionId) || undefined });
  if (!pane) return res.status(404).json({ ok: false, message: reason });

  pushFrame(paneId, 'Looking into this alongside the work already running.');

  // Fire and forget. runInquiry settles its own pane on every exit including
  // failure, so there is no path where this leaves a pane spinning — and a
  // rejection here must not become an unhandled rejection that takes the
  // process down over a question.
  void runInquiry({
    paneId, parentPaneId, question,
    tenantId,
    userId: text(body.userId) || 'operator',
  }).catch(() => { settlePane(paneId, 'FAILED', 'The inquiry could not be started.'); });

  return res.json({ ok: true, data: { paneId: pane.paneId, parentPaneId, title: pane.title, status: pane.status, watch: `/api/elicitation/pane/${encodeURIComponent(paneId)}` } });
});

/** One pane, for polling an inquiry that is still working. */
elicitationRouter.get('/pane/:paneId', (req: Request, res: Response) => {
  expireAbandonedWorkflows(); // lazily, on access — no sweeper timer
  const viewer = wallViewer(req, res);
  const raw = getPane(String(req.params.paneId));
  const pane = raw ? paneForViewer(raw, viewer) : null;
  // Another tenant's pane is answered exactly like a missing one — its existence is not confirmed either.
  if (!pane) return res.status(404).json({ ok: false, message: 'No such pane.' });
  return res.json({ ok: true, data: { pane, children: childPanesForViewer(pane.paneId, viewer) } });
});

/** The wall — every feed, running work first — as THIS viewer may see it (tenant-scoped on the server). */
elicitationRouter.get('/wall', (req: Request, res: Response) => {
  const sessionId = text(req.query.sessionId);
  expireAbandonedWorkflows(); // lazily, on access — a silent publisher's pane is settled ABANDONED, not left LIVE
  return res.json({ ok: true, data: { panes: wallForViewer(wallViewer(req, res), sessionId || undefined) } });
});

/** What Solomon currently believes, so the operator can check it mid-interview. */
elicitationRouter.get('/session/:sessionId', (req: Request, res: Response) => {
  const sessionId = String(req.params.sessionId);
  const session = sessions.get(sessionId) ?? restore(sessionId)?.session;
  if (!session) return res.status(404).json({ ok: false, message: 'No session.' });
  return res.json({
    ok: true,
    data: {
      goal: session.goal, deliverable: session.deliverable, forWhom: session.forWhom,
      answers: session.answers, corrections: session.corrections, edits: session.edits,
      awaiting: session.askedSlotId ?? null,
      evidence: sessionAsEvidence(session),
    },
  });
});

/** Throw it away — as easy as picking it up. */
elicitationRouter.delete('/session/:sessionId', (req: Request, res: Response) => {
  const sessionId = String(req.params.sessionId);
  sessions.delete(sessionId);
  const discarded = discardSession(sessionId);
  settlePane(projectPaneId(sessionId), 'DONE', 'Discarded.');
  return res.json({ ok: true, data: { discarded } });
});

/** Interviews the operator could pick back up. */
elicitationRouter.get('/sessions', (_req: Request, res: Response) => {
  return res.json({
    ok: true,
    data: {
      sessions: recentSessions().map((s) => ({
        sessionId: s.sessionId, goal: s.goal, deliverable: s.deliverable,
        startedAt: s.startedAt, touchedAt: s.touchedAt,
        answered: Object.keys(s.answers).length,
      })),
    },
  });
});
