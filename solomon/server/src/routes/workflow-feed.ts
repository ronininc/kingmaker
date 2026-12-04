import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { getPane, openPane, pushFrame, settlePane } from '../runtime/evidence-feed.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { expireAbandonedWorkflows, publishWorkflowTurnEvent, releaseWorkflowLease, renewWorkflowLease } from '../runtime/workflow-lease.js';

// WORKFLOW FEED — the CCTV pair for dev work. A local publisher (scripts/workflow-feed.mjs) runs a real
// command on this machine and streams its output here; the same publisher reads the linked GitHub page's
// status with the operator's own `gh` login and posts it beside the output. The console draws the pane as
// two tiles: LOCAL (what is running here) and GITHUB (the live page, or its status card).
//
// Local-only by construction: the wall is shown to the operator as the truth of what Solomon is doing, so
// only a process physically on this machine may write to it. No credential ever passes through here.

export const workflowFeedRouter = Router();

/**
 * Lines kept from one batch: the LOCAL tile's whole tail (LOCAL_TAIL_LINES in workflowCctvModel). The publisher
 * sends at most this many per post; anything beyond it is replaced by an explicit omission line, never dropped
 * silently.
 */
export const MAX_LINES_PER_BATCH = 200;
const MAX_LINE_CHARS = 400;
/** Checks shown by name; every check still counts toward the aggregate. */
export const MAX_CHECKS_LISTED = 20;
const MAX_CHECKS_COUNTED = 2000;
const PASSING = new Set(['SUCCESS', 'PASS', 'NEUTRAL', 'SKIPPED']);
const FAILING = new Set(['FAILURE', 'FAIL', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

/** passing | failing | pending — the same classification the console's CCTV model uses. */
export function checkBucket(state: unknown): 'passing' | 'failing' | 'pending' {
  const s = String(state ?? '').toUpperCase();
  return PASSING.has(s) ? 'passing' : FAILING.has(s) ? 'failing' : 'pending';
}
const GITHUB_PAGE = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})(?:\/pull\/(\d{1,9}))?\/?$/;

workflowFeedRouter.use((req, res, next) => {
  if (!isDirectLocalPeer(req)) { res.status(403).json({ ok: false, error: 'LOCAL_PUBLISHER_REQUIRED' }); return; }
  if (req.method !== 'GET' && !req.is('application/json')) { res.status(415).json({ ok: false }); return; }
  next();
});

/** owner/repo/pull from a github.com page URL, or null. Structured so the desktop never gets a raw URL. */
export function githubTargetFromUrl(value: unknown): { owner: string; repo: string; pull?: number; url: string } | null {
  const match = typeof value === 'string' ? GITHUB_PAGE.exec(value.trim()) : null;
  if (!match || /^\.+$/.test(match[2])) return null;
  const pull = match[3] ? Number(match[3]) : undefined;
  return { owner: match[1], repo: match[2], ...(pull ? { pull } : {}), url: `https://github.com/${match[1]}/${match[2]}${pull ? `/pull/${pull}` : ''}` };
}

function clip(value: unknown, max: number): string {
  // Strip ANSI colour codes and other control characters; the tile is text, not a terminal emulator.
  return String(value ?? '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max);
}

/** The publisher cuts an unterminated stream at this many chars per line (scripts/workflow-feed.mjs). */
export const MAX_INPUT_LINE_CHARS = 8192;
/** Marks the 2nd..nth display line of one long output line. */
export const CONTINUATION = '↪ ';

/**
 * One output line → display lines of at most MAX_LINE_CHARS. A long line is SPLIT into continuation lines,
 * never clipped; past MAX_INPUT_LINE_CHARS (more than any conforming publisher sends) the cut is stated.
 */
export function displayLines(value: unknown): string[] {
  const clean = clip(value, Number.MAX_SAFE_INTEGER);
  const kept = clean.slice(0, MAX_INPUT_LINE_CHARS);
  const out = [kept.slice(0, MAX_LINE_CHARS)];
  const step = MAX_LINE_CHARS - CONTINUATION.length;
  for (let i = MAX_LINE_CHARS; i < kept.length; i += step) out.push(CONTINUATION + kept.slice(i, i + step));
  if (clean.length > kept.length) out.push(`${CONTINUATION}… ${clean.length - kept.length} more char(s) on this line not shown`);
  return out;
}

function workflowPane(req: Request, res: Response) {
  const pane = getPane(String(req.params.paneId));
  if (!pane || pane.kind !== 'WORKFLOW') { res.status(404).json({ ok: false, message: 'No such workflow pane.' }); return null; }
  return pane;
}

// /open is IDEMPOTENT per registration: the publisher sends one client-generated id with every attempt, so a
// retry after a lost response returns the same pane — no second pane, no second start event. Bounded.
const REGISTRATION_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_REGISTRATIONS = 256;
const registrations = new Map<string, string>();

workflowFeedRouter.post('/open', (req: Request, res: Response) => {
  expireAbandonedWorkflows();
  const registrationId = typeof req.body?.registrationId === 'string' && REGISTRATION_ID.test(req.body.registrationId) ? req.body.registrationId : null;
  const existing = registrationId ? registrations.get(registrationId) : undefined;
  if (existing && getPane(existing)?.kind === 'WORKFLOW') { renewWorkflowLease(existing); return res.json({ ok: true, data: { paneId: existing, replayed: true } }); }
  const title = clip(req.body?.title, 160).trim();
  if (!title) return res.status(400).json({ ok: false, message: 'A title is required.' });
  const github = req.body?.githubUrl == null ? null : githubTargetFromUrl(req.body.githubUrl);
  if (req.body?.githubUrl != null && !github) return res.status(400).json({ ok: false, message: 'githubUrl must be a github.com repository or pull request page.' });
  // The GitHub target is DURABLE pane metadata, not only a frame: a fast, verbose command can push the /open
  // frame out of the bounded frame window before the first gh read lands, and the tile must still know its page.
  const pane = openPane({ paneId: `workflow-${randomUUID()}`, kind: 'WORKFLOW', title, ...(github ? { meta: { githubTarget: github } } : {}) });
  if (registrationId) {
    registrations.set(registrationId, pane.paneId);
    while (registrations.size > MAX_REGISTRATIONS) registrations.delete(registrations.keys().next().value as string);
  }
  renewWorkflowLease(pane.paneId);
  const command = typeof req.body?.command === 'string' && req.body.command ? displayLines(`$ ${req.body.command}`) : [];
  pushFrame(pane.paneId, command[0] ?? 'workflow started', { channel: 'local', lines: command, ...(github ? { github: { target: github } } : {}) });
  // EVENTS, NOT POLLING: the console learns a workflow started from the tenant turn feed it already holds
  // open, and turns the square to the wall. The audience is the console(s) open ON this machine, under
  // whatever tenant they are signed in to (see publishWorkflowTurnEvent) — never another tenant's viewer.
  publishWorkflowTurnEvent(pane.paneId, 'executing', `workflow: ${title}`);
  return res.json({ ok: true, data: { paneId: pane.paneId } });
});

/** Local output lines (batched) and/or a GitHub status snapshot. Every accepted post renews the pane's lease. */
workflowFeedRouter.post('/:paneId/frames', (req: Request, res: Response) => {
  expireAbandonedWorkflows();
  const pane = workflowPane(req, res);
  if (!pane) return;
  if (pane.status !== 'RUNNING') return res.status(409).json({ ok: false, message: `Pane already settled (${pane.status}).` });
  renewWorkflowLease(pane.paneId);
  const raw: unknown[] = Array.isArray(req.body?.lines) ? req.body.lines : [];
  // Long lines become continuation lines first; then the batch keeps its last MAX_LINES_PER_BATCH display
  // lines, and anything before them is counted in an explicit omission line.
  const expanded = raw.slice(-MAX_LINES_PER_BATCH).flatMap((line) => displayLines(line));
  const omitted = Math.max(0, raw.length - MAX_LINES_PER_BATCH) + Math.max(0, expanded.length - MAX_LINES_PER_BATCH);
  const lines = [
    ...(omitted ? [`… ${omitted} earlier line(s) in this batch omitted (over ${MAX_LINES_PER_BATCH} per batch)`] : []),
    ...expanded.slice(-MAX_LINES_PER_BATCH),
  ];
  if (lines.length) pushFrame(pane.paneId, lines.at(-1) || 'output', { channel: 'local', lines, ...(omitted ? { omitted } : {}) });
  const status = req.body?.github;
  if (status && typeof status === 'object') {
    const target = githubTargetFromUrl(status.url);
    if (target) {
      const all = (Array.isArray(status.checks) ? status.checks.slice(0, MAX_CHECKS_COUNTED) : [])
        .map((check: any) => ({ name: clip(check?.name, 120), state: clip(check?.state, 24) }));
      // Counts cover EVERY check; only the list is cut — failing first, so a named failure is never the one
      // left off — and the cut is flagged, so the tile can never read healthy over an omitted failure.
      const checkCounts = { passing: 0, failing: 0, pending: 0, total: all.length };
      for (const check of all) checkCounts[checkBucket(check.state)] += 1;
      const rank = { failing: 0, pending: 1, passing: 2 } as const;
      const checks = all.map((check: { name: string; state: string }, i: number) => ({ check, i }))
        .sort((a: any, b: any) => (rank[checkBucket(a.check.state)] - rank[checkBucket(b.check.state)]) || a.i - b.i)
        .slice(0, MAX_CHECKS_LISTED).map(({ check }: { check: { name: string; state: string } }) => check);
      const readFailed = status.readFailed === true;
      pushFrame(pane.paneId, readFailed ? `GitHub: read failed — ${target.url}` : `GitHub: ${clip(status.title, 160) || target.url}`, {
        channel: 'github',
        github: {
          target, title: clip(status.title, 200), state: clip(status.state, 24), mergeable: clip(status.mergeable, 24),
          mergeState: clip(status.mergeState, 24), headRef: clip(status.headRef, 120), baseRef: clip(status.baseRef, 120), checks,
          checkCounts, checksTruncated: all.length > checks.length,
          ...(readFailed ? { readFailed: true } : {}),
          note: clip(status.note, 300), readAt: new Date().toISOString(),
        },
      });
    }
  }
  return res.json({ ok: true });
});

/** A quiet command's publisher renews its lease without a frame, so it is not mistaken for abandoned. */
workflowFeedRouter.post('/:paneId/heartbeat', (req: Request, res: Response) => {
  expireAbandonedWorkflows();
  const pane = workflowPane(req, res);
  if (!pane) return;
  if (pane.status !== 'RUNNING') return res.status(409).json({ ok: false, message: `Pane already settled (${pane.status}).` });
  renewWorkflowLease(pane.paneId);
  return res.json({ ok: true });
});

workflowFeedRouter.post('/:paneId/settle', (req: Request, res: Response) => {
  const pane = workflowPane(req, res);
  if (!pane) return;
  const status = req.body?.status === 'DONE' || req.body?.status === 'FAILED' || req.body?.status === 'BLOCKED' ? req.body.status : 'DONE';
  // A publisher that went quiet and came back may still report the real outcome over ABANDONED (unknown).
  if (pane.status !== 'RUNNING' && pane.status !== 'ABANDONED') return res.status(409).json({ ok: false, message: `Pane already settled (${pane.status}).` });
  releaseWorkflowLease(pane.paneId);
  settlePane(pane.paneId, status, req.body?.reason ? clip(req.body.reason, 300) : undefined);
  publishWorkflowTurnEvent(pane.paneId, status === 'DONE' ? 'executed' : 'failed', `workflow ${status.toLowerCase()}: ${pane.title}`, { status }, { final: true });
  return res.json({ ok: true });
});
