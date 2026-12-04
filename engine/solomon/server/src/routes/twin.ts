// TWIN ROUTE — the board the console renders, and the media it renders in it.
//
// One read endpoint and one file endpoint. Everything interesting happens in
// pane-twin-binding.ts, which is pure and tested; this is the seam.

import { Router, type Request, type Response } from 'express';
import { createReadStream, existsSync, statSync, realpathSync } from 'node:fs';
import path, { extname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { wallDeltaForViewer, wallForViewer } from '../runtime/evidence-feed.js';
import { panesToBoard } from '../runtime/pane-twin-binding.js';
import { runKnot, readIntent } from '../runtime/engine-knot.js';
import { boundViewerTenantIdOrNull, requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';

export const twinRouter = Router();

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The server-bound viewer (see routes/elicitation.ts wallViewer): tenant-owned panes reach only their tenant. */
const boardViewer = (req: Request, res: Response) => boundViewerTenantIdOrNull(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
/** The same bound viewer for the intent routes (the tenant may be named in the body). */
const intentViewer = (req: Request, res: Response) => boundViewerTenantIdOrNull(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT });

/** What the board should show right now — the full snapshot, unconditionally. */
twinRouter.get('/board', (req: Request, res: Response) => {
  const sessionId = text(req.query.sessionId);
  const board = panesToBoard(wallForViewer(boardViewer(req, res), sessionId || undefined));
  return res.json({ ok: true, data: board, ...board });
});

/**
 * ONLY WHAT MOVED — the incremental companion to /board.
 *
 * The console polls this with the `cursor` it last received; it gets back just the
 * panes that changed and the ids that vanished since then, plus a new cursor to
 * carry forward. This is what makes the feed cheap on an 8GB machine: /board
 * re-serialises the whole wall several times a second, this re-serialises one line.
 *
 * A caller with no cursor — a fresh tab, or a reconnect that lost its place — is
 * handed a full baseline (the same board /board returns), so a new subscriber is
 * never left staring at a blank wall while it waits for the next change. The full
 * snapshot path above is untouched: this is purely additive.
 */
twinRouter.get('/board/delta', (req: Request, res: Response) => {
  const sessionId = text(req.query.sessionId);
  const raw = text(req.query.cursor) || text(req.query.since);
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  const since = Number.isFinite(parsed) ? parsed : undefined;
  const delta = wallDeltaForViewer(boardViewer(req, res), since, sessionId || undefined);
  const board = panesToBoard(delta.panes);
  return res.json({
    ok: true,
    cursor: delta.cursor,
    baseline: delta.baseline,
    removed: delta.removed,
    data: board,
    ...board,
  });
});

/**
 * ONE SPOKEN INTENT, EVERY ENGINE THAT CAN HELP.
 *
 * The door that was missing. "Build me a walkthrough of the showroom" decomposes
 * across Fabrication, Titan and CodeGen, runs them by dependency with each
 * feeding the next, and puts the whole thing on the board as a job pane with a
 * child per stage.
 *
 * Returns as soon as the work is ON THE BOARD rather than when it finishes: a
 * three-engine production is minutes, a request that blocks for minutes times
 * out, and the board is the progress report.
 *
 * A DISPLAY intent never starts an engine — see readIntent. Asking to see the
 * render you already made must not produce a second one.
 */
twinRouter.post('/intent', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const said = text(body.text);
    if (!said) return res.status(400).json({ ok: false, message: 'Nothing was said.' });
    const result = await runKnot({
      text: said,
      // The PRODUCE job runs as the SERVER-BOUND tenant (the session's tenant; a guest is the local primary).
      // A body/x-tenant-id naming any other tenant is refused, never trusted: otherwise any caller could start
      // a production under another existing tenant.
      tenantId: requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: LOCAL_PRIMARY_TENANT }),
      // A DISPLAY target is picked from the wall as the SERVER-BOUND viewer sees it — never another tenant's pane.
      viewerTenantId: intentViewer(req, res),
      sessionId: text(body.sessionId) || undefined,
      wait: body.wait === true,
    });
    return res.json({ ok: true, data: result, ...result });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(500).json({ ok: false, message: error instanceof Error ? error.message : 'intent failed' });
  }
});

/** What an utterance WOULD do, without doing it. */
twinRouter.post('/intent/preview', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return res.json({ ok: true, data: readIntent(text(body.text), intentViewer(req, res)) });
});

/**
 * Directories a render or capture may legitimately have written into.
 *
 * An ALLOW-LIST, resolved and compared after following symlinks. The path
 * arrives in a query string, and a media endpoint that serves whatever path it
 * is handed is an arbitrary-file-read hole — "../../.ssh/id_rsa" is the whole
 * attack and it needs no cleverness. Encoding tricks and symlinks are why this
 * compares realpaths rather than doing prefix arithmetic on the raw string.
 */
function allowedRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  // os.homedir(): the real per-user profile on Windows too (HOME is unset there; the old '/tmp'
  // fallback allow-listed a machine-wide C:\tmp\.solomon instead of the user's own renders).
  const home = env.HOME || homedir();
  return [
    resolve(home, '.solomon', 'renders'),
    resolve(home, '.solomon', 'captures'),
    resolve(home, '.solomon', 'corpus'),
    ...(env.SOLOMON_TWIN_MEDIA_ROOT ? [resolve(env.SOLOMON_TWIN_MEDIA_ROOT)] : []),
  ];
}

const SERVABLE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
};

/**
 * Is `candidate` the root itself or somewhere beneath it? Both must already be absolute, resolved
 * (and, for the media route, realpath'd). Decided with path.relative, never string-prefix arithmetic:
 * a hard-coded '/' separator never matched Windows' backslash paths (every twin media request was a
 * 403 there), and a bare prefix test lets "/renders-evil" pass for "/renders". `pathApi` lets the
 * win32 rules be proven on any host.
 */
export function isPathWithinRoot(root: string, candidate: string, pathApi: Pick<typeof path, 'relative' | 'isAbsolute'> = path): boolean {
  const rel = pathApi.relative(root, candidate);
  if (rel === '') return true;
  // '..' alone or a leading '..' segment (not a name that merely starts with dots, like '..cache').
  const escapes = rel === '..' || rel.startsWith('../') || rel.startsWith('..\\');
  return !escapes && !pathApi.isAbsolute(rel);
}

/** Serve a rendered frame or a capture, and nothing else. */
twinRouter.get('/media', (req: Request, res: Response) => {
  const requested = text(req.query.path);
  if (!requested) return res.status(400).json({ ok: false, message: 'No path.' });

  const type = SERVABLE[extname(requested).toLowerCase()];
  // Extension allow-list BEFORE touching the filesystem: even inside a permitted
  // directory, this endpoint exists to show pictures, not to hand out whatever
  // else happens to be sitting there.
  if (!type) return res.status(415).json({ ok: false, message: 'Not a servable media type.' });

  let real: string;
  try {
    if (!existsSync(requested)) return res.status(404).json({ ok: false, message: 'Not found.' });
    real = realpathSync(requested);
    if (!statSync(real).isFile()) return res.status(400).json({ ok: false, message: 'Not a file.' });
  } catch {
    return res.status(404).json({ ok: false, message: 'Not found.' });
  }

  const permitted = allowedRoots().some((root) => {
    try {
      const realRoot = existsSync(root) ? realpathSync(root) : root;
      return isPathWithinRoot(realRoot, real);
    } catch {
      return false;
    }
  });
  if (!permitted) return res.status(403).json({ ok: false, message: 'That file is outside the media roots.' });

  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, max-age=30');
  return createReadStream(real).pipe(res);
});
