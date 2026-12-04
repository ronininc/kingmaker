import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { loginPortalSessionState, readThroughLivePortalPage } from './governed-browser-write-runtime.js';
import { extractInstagramProfileFromHtml, instagramProfileUrl, type InstagramProfileFacts } from './instagram-web-dom.js';

// ── INSTAGRAM PROFILE READ (through the operator's own portal) ───────────────────
//
// Instagram has hardened logged-out extraction: yt-dlp on a public profile returns "Unable to
// extract data" (measured 2026-09-23), and the governed HTML fetch gets a sign-in shell. So the
// one host where a small local business most reliably posts is the one Solomon cannot read —
// which is exactly where the operator's own Google search found their client.
//
// Signed in through the governed portal the operator already opened once, the same page simply
// renders and can be READ. This reuses that session rather than opening a second way in: the
// portal, its fencing and the operator's one-time consent are already built and proven for the
// DM watcher, and a second scraper would be a second thing to secure.
//
// Three properties make this safe to call from a research turn:
//
//   READ-ONLY. readThroughLivePortalPage evaluates the page and returns HTML. Nothing is typed,
//   clicked, followed or sent. The DM lane's send path is not reachable from here.
//
//   NEVER OPENS A LOGIN. If the operator has not signed in, this reports that plainly and stops.
//   It does not prompt, does not navigate to a login form, and does not touch a credential —
//   opening a session is the operator's act, performed in the portal, on purpose.
//
//   HONEST WHEN IT CANNOT READ. A signed-out session, a drifted DOM or an empty capture each
//   return a named reason. An empty profile is drift, never an empty success — the failure mode
//   this whole thread has been about is confident emptiness dressed as an answer.

export type InstagramProfileStatus =
  | 'READ'                 // the profile was read through a live session
  | 'SESSION_REQUIRED'     // the operator has not opened the Instagram portal
  | 'READ_FAILED'          // the session exists but the read did not complete
  | 'DRIFT';               // the page rendered but carried no profile signal

export interface InstagramProfileResult {
  status: InstagramProfileStatus;
  handle: string;
  url: string;
  facts: InstagramProfileFacts | null;
  drift: string[];
  /** Plain sentence for the feed and the answer — always populated. */
  reason: string;
}

export interface InstagramProfileReadDeps {
  sessionState?: typeof loginPortalSessionState;
  readPage?: typeof readThroughLivePortalPage;
  adapter?: unknown;
}

/**
 * Read a business's public Instagram profile through the operator's governed session.
 *
 * Returns SESSION_REQUIRED rather than attempting a sign-in when no session is live: that is the
 * operator's decision to make in the portal, and a research turn is not the place to ask for it.
 */
export async function readInstagramProfile(
  input: { tenantId: string; handle: string; account?: string; timeoutMs?: number },
  deps: InstagramProfileReadDeps = {},
): Promise<InstagramProfileResult> {
  const handle = String(input.handle ?? '').replace(/^@/, '').trim();
  const url = instagramProfileUrl(handle);
  const base = { handle, url, facts: null as InstagramProfileFacts | null, drift: [] as string[] };
  if (!handle) return { ...base, status: 'READ_FAILED', reason: 'no instagram handle was given' };

  const account = input.account ?? 'default';
  const sessionState = deps.sessionState ?? loginPortalSessionState;
  const state = sessionState('instagram', input.tenantId, account);
  if (!state || state.status !== 'LIVE') {
    return {
      ...base,
      status: 'SESSION_REQUIRED',
      reason: `I can read ${handle}'s Instagram once you have signed in to the Instagram portal — Instagram does not serve profiles to a logged-out reader. Open the portal and sign in once; I will not sign in for you.`,
    };
  }

  const adapter = deps.adapter ?? getPortalAdapter('instagram');
  if (!adapter) return { ...base, status: 'READ_FAILED', reason: 'no instagram portal adapter is registered' };

  const readPage = deps.readPage ?? readThroughLivePortalPage;
  let html = '';
  try {
    const result = await readPage<string>({
      provider: 'instagram',
      adapter: adapter as never,
      tenantId: input.tenantId,
      account,
      timeoutMs: Math.max(10_000, Math.min(input.timeoutMs ?? 20_000, 45_000)),
      read: async (page: any) => {
        // Navigation is fenced to instagram.com by the governed runtime; this only asks for the
        // profile page and takes its HTML. No interaction of any kind.
        await page.goto?.(url, { waitUntil: 'domcontentloaded' });
        return String(await page.content?.() ?? '');
      },
    });
    if (!result.ok) {
      return {
        ...base,
        status: result.status === 'READ_SESSION_REQUIRED' ? 'SESSION_REQUIRED' : 'READ_FAILED',
        reason: result.reason ?? `the Instagram portal read did not complete (${result.status})`,
      };
    }
    html = String(result.data ?? '');
  } catch (error) {
    return { ...base, status: 'READ_FAILED', reason: `the Instagram portal read failed: ${(error as Error)?.message ?? 'unknown error'}` };
  }

  const parsed = extractInstagramProfileFromHtml(html, handle);
  if (!parsed.facts) {
    const signedOut = parsed.drift.some((entry) => entry.startsWith('INSTAGRAM_SIGNED_OUT'));
    return {
      ...base,
      status: signedOut ? 'SESSION_REQUIRED' : 'DRIFT',
      drift: parsed.drift,
      reason: signedOut
        ? `the Instagram portal session is no longer signed in — open the portal and sign in again`
        : `Instagram's page rendered but carried no profile signal: ${parsed.drift.join('; ')}`,
    };
  }

  const facts = parsed.facts;
  const summary = [
    facts.displayName ? `${facts.displayName} (@${facts.handle})` : `@${facts.handle}`,
    facts.category,
    facts.bio,
    facts.followers ? `${facts.followers} followers` : null,
    facts.website,
  ].filter(Boolean).join(' · ');

  return {
    status: 'READ',
    handle,
    url,
    facts,
    drift: parsed.drift,
    reason: `read through your signed-in Instagram portal: ${summary}`,
  };
}
