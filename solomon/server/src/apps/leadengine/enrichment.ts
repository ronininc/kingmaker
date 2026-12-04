// NATIVE EXTRACTION — leadengine enrichment stages, native in Solomon's spine. Ports the native-friendly
// enrichers from apps/leadengine/backend/app/pipeline/{email_discovery,email_verify,phone}.py. Each stage
// stamps provenance and leaves unknowns Unknown — it never invents a value.
//
// External OSINT (theHarvester/Photon) and SMTP mailbox confirmation (Reacher, AGPL, port 25) are NOT
// ported as libraries — they are Python executables / optional services. They become INJECTABLE governed
// seams here: when absent, discovery is honestly pattern-only and verification is MX-only. The genuinely
// native parts (role-pattern synthesis, syntax+MX verification, NANP phone validation) need no dependency.
import { promises as dns } from 'node:dns';
import { defaultResolver, isFetchableAddress } from '../../runtime/native-web-fetch.js';
import { LeadRecord } from './lead-record.js';

// ── Email discovery ──────────────────────────────────────────────────────────
const ROLE_LOCALPARTS = ['info', 'contact', 'sales', 'hello', 'office'];

/** External email recon (theHarvester/Photon), injected. Returns OBSERVED addresses with their source. */
export type EmailRecon = (domain: string) => Promise<Array<{ email: string; source: string; url?: string }>>;
/** Host-publicness check (SSRF gate) — defaults to Solomon's address classifier. */
export type HostPublicCheck = (host: string) => Promise<boolean>;

/** Default SSRF gate: resolve the host and require EVERY address be public/fetchable (reuses native-web-fetch). */
export const defaultIsPublicHost: HostPublicCheck = async (host) => {
  const h = (host || '').trim().toLowerCase();
  if (!h || /[/\s:]/.test(h)) return false; // reject paths/ports/whitespace, like net_guard.safe_bare_domain
  try {
    const addrs = await defaultResolver(h);
    return addrs.length > 0 && addrs.every((a) => isFetchableAddress(a.address));
  } catch { return false; }
};

function addEmail(rec: LeadRecord, raw: string, source: string, url = '', observed = true): void {
  const addr = raw.trim().toLowerCase();
  if (!addr || addr.split('@').pop() !== rec.domain) return; // never accept an off-domain address
  const wasNew = !rec.emails.includes(addr);
  if (wasNew) { rec.emails.push(addr); rec.stamp('emails', source, url); }
  if (observed) {
    // A real source saw this address — promote it out of the synthesized/pattern set.
    const i = rec.patternEmails.indexOf(addr);
    if (i >= 0) rec.patternEmails.splice(i, 1);
  } else if (wasNew && !rec.patternEmails.includes(addr)) {
    rec.patternEmails.push(addr); // synthesized from the domain; unverified until a source observes it
  }
}

export async function discoverEmails(rec: LeadRecord, opts: { recon?: EmailRecon; isPublicHost?: HostPublicCheck } = {}): Promise<void> {
  if (!rec.domain) {
    rec.note(`${rec.businessName}: no domain — email discovery limited to none`);
    rec.addFlag('no_domain');
    return;
  }
  // Generic business inboxes — synthesized, UNVERIFIED (ride along as candidates in patternEmails).
  for (const lp of ROLE_LOCALPARTS) addEmail(rec, `${lp}@${rec.domain}`, 'role-pattern (generic business inbox)', `http://${rec.domain}`, false);

  // SSRF guard: only point external recon at a host that resolves to public IPs.
  const isPublic = opts.isPublicHost ?? defaultIsPublicHost;
  if (!(await isPublic(rec.domain))) {
    rec.note(`${rec.domain}: not a public host — skipped external recon (SSRF guard)`);
    return;
  }
  if (opts.recon) {
    try {
      for (const f of await opts.recon(rec.domain)) addEmail(rec, f.email, f.source, f.url ?? `http://${rec.domain}`, true);
    } catch {
      rec.note(`${rec.domain}: external email recon failed — pattern-only email discovery for this lead`);
    }
  } else {
    rec.note('external email recon not configured — pattern-only email discovery for this run');
  }
}

// ── Email verification ───────────────────────────────────────────────────────
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** MX resolver — returns the domain's MX exchange hosts ([] = domain does not accept mail). */
export type MxResolver = (domain: string) => Promise<string[]>;
/** Optional SMTP mailbox confirmation (Reacher). Returns true if the mailbox is reachable. */
export type SmtpConfirm = (addr: string) => Promise<boolean | null>;

export const defaultResolveMx: MxResolver = async (domain) => {
  try { return (await dns.resolveMx(domain)).map((r) => r.exchange).filter(Boolean); }
  catch { return []; } // ENOTFOUND / ENODATA → no mail exchanger
};

/**
 * Syntax + MX verification. Passing MX keeps an address in `emails` (the DOMAIN accepts mail) — it does
 * NOT prove the mailbox. Only the optional SMTP stage promotes an address to `verifiedEmails`. Pattern
 * (synthesized) addresses that pass MX stay in patternEmails — flagged unverified — exactly as in Python.
 */
export async function verifyEmails(rec: LeadRecord, opts: { resolveMx?: MxResolver; smtpConfirm?: SmtpConfirm } = {}): Promise<void> {
  const resolveMx = opts.resolveMx ?? defaultResolveMx;
  const kept: string[] = [];
  const verified: string[] = [];
  const keptPattern: string[] = [];

  for (const raw of [...rec.emails]) {
    const isPattern = rec.patternEmails.includes(raw);
    const norm = raw.trim().toLowerCase();
    if (!EMAIL_RE.test(norm)) { rec.addFlag('email_undeliverable_dropped'); continue; }
    const domain = norm.split('@').pop() as string;
    const mx = await resolveMx(domain).catch(() => [] as string[]);
    if (mx.length === 0) { rec.addFlag('email_undeliverable_dropped'); continue; } // no MX → not deliverable
    kept.push(norm);
    if (isPattern) keptPattern.push(norm); // MX ≠ mailbox: a synthesized address stays unverified
    if (opts.smtpConfirm && (await opts.smtpConfirm(norm)) === true) verified.push(norm);
  }

  rec.emails = kept;
  rec.patternEmails = keptPattern;
  if (kept.length) rec.stamp('emails', 'email-validator (syntax+MX)');
  if (verified.length) { rec.verifiedEmails = verified; rec.stamp('verifiedEmails', 'SMTP mailbox check (Reacher)'); }
  if (!kept.length) rec.addFlag('email_unreachable');
}

// ── Phone validation (NANP + E.164 international) ─────────────────────────────
/** Optional line-type classifier (e.g. a libphonenumber-js adapter). Absent → line type stays Unknown. */
export type LineClassifier = (e164: string) => string;

/**
 * Structural phone validation → E.164. Domestic numbers are validated against the NANP national-number
 * rules (10 digits, [2-9] area/exchange). A non-NANP number written in E.164 form (a leading '+' followed
 * by a country code + national number, 8..15 total digits per E.164) is accepted as a well-formed
 * international phone — so a real OSM number like +44 20 7946 0958 is a reachable channel, not
 * phone_unparseable. Returns { invalid } only when no valid form can be formed.
 */
export function toE164Nanp(raw: string): { e164: string } | { invalid: 'unparseable' | 'invalid' } {
  const trimmed = (raw || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');

  // Domestic (NANP): a bare 10-digit number, or 11 digits with the '1' country code.
  if (digits.length === 10 || (digits.length === 11 && digits.startsWith('1'))) {
    const national = digits.length === 11 ? digits.slice(1) : digits;
    // NANP: area + exchange codes are [2-9]\d\d; subscriber is \d{4}.
    if (!/^[2-9]\d{2}[2-9]\d{2}\d{4}$/.test(national)) return { invalid: 'invalid' };
    return { e164: '+1' + national };
  }

  // International E.164: an explicit leading '+', a sane country code (first digit 1-9),
  // and 8..15 total digits (E.164 max is 15). This is not NANP, so keep it as-is.
  if (hasPlus && digits.length >= 8 && digits.length <= 15 && /^[1-9]/.test(digits)) {
    return { e164: '+' + digits };
  }

  return { invalid: 'unparseable' };
}

/**
 * Validate + canonicalize the OSM-provided phone to E.164 and classify the line type. Native NANP
 * structural validation (no dependency); line-type classification is delegated to an injectable
 * classifier (wire libphonenumber-js for full parity) — absent, the line type honestly stays "Unknown".
 */
export function enrichPhone(rec: LeadRecord, opts: { classifyLine?: LineClassifier } = {}): void {
  if (!rec.phone) return;
  const parsed = toE164Nanp(rec.phone);
  if ('invalid' in parsed) {
    rec.addFlag(parsed.invalid === 'unparseable' ? 'phone_unparseable' : 'phone_invalid');
    if (parsed.invalid === 'invalid') rec.phoneValid = false;
    return;
  }
  rec.phoneValid = true;
  rec.phone = parsed.e164;
  rec.phoneLineType = opts.classifyLine ? opts.classifyLine(parsed.e164) : 'Unknown';
  rec.stamp('phoneLineType', opts.classifyLine ? 'libphonenumber (injected classifier)' : 'E.164 structural validation (NANP + international)');
}

// ── Socials / identity ───────────────────────────────────────────────────────
// holehe (email -> which sites have an account) / maigret / sherlock are Python OSINT executables, not
// libraries — injected as a governed seam. Tool-gated AND input-gated: absent tool or nothing to resolve
// from → an honest coverage note, never an invented profile.
export type HoleheProbe = (email: string) => Promise<string[]>; // site names where the email has an account

export async function enrichSocials(rec: LeadRecord, opts: { holehe?: HoleheProbe } = {}): Promise<void> {
  if (rec.emails.length && opts.holehe) {
    try {
      for (const site of await opts.holehe(rec.emails[0])) {
        if (site && !(site in rec.socials)) rec.socials[site] = `account exists for ${rec.emails[0]}`;
      }
      if (Object.keys(rec.socials).length) rec.stamp('socials', 'holehe (email->accounts)');
    } catch { rec.note('social/identity probe failed — socials not enriched'); }
    return;
  }
  if (!opts.holehe) rec.note('Social/identity tools (holehe/maigret/sherlock) not configured — socials not enriched');
  else rec.note('No email/handle available to resolve socials from — socials not enriched');
}

// ── Media / activity ─────────────────────────────────────────────────────────
// Pulls PUBLIC reels/clips ONLY from a channel we already confirmed (an http URL in socials), never a blind
// name search — a mismatch would fabricate an activity signal. yt-dlp is a subprocess seam; the count + a
// couple of clip URLs become an activity/trigger signal. Recency stays null (not reliable from a flat list).
export type ChannelMediaFetch = (channelUrl: string) => Promise<{ count: number; urls: string[] }>;
export type UrlPublicCheck = (url: string) => Promise<boolean>;

function confirmedChannel(rec: LeadRecord): string | null {
  for (const v of Object.values(rec.socials)) if (typeof v === 'string' && v.startsWith('http')) return v;
  return null;
}

/** Default SSRF gate for a full URL: http(s) + a public host (reuses the host check). */
export const defaultIsPublicUrl: UrlPublicCheck = async (url) => {
  let host = '';
  try { const u = new URL(url); if (u.protocol !== 'http:' && u.protocol !== 'https:') return false; host = u.hostname; }
  catch { return false; }
  return defaultIsPublicHost(host);
};

/**
 * The real media/activity probe: public metadata only, no credentials, bounded.
 * Kept as an exported default so the seam is filled everywhere rather than per-caller, and
 * still overridable by tests that must not spawn a subprocess.
 */
export const defaultChannelMediaFetch: ChannelMediaFetch = async (channelUrl) => {
  const { probePublicMedia } = await import('../../runtime/public-media-probe.js');
  const result = await probePublicMedia(channelUrl);
  return { count: result.count, urls: result.items.map((item) => item.url).filter(Boolean) };
};

export async function enrichMedia(rec: LeadRecord, opts: { fetchChannelMedia?: ChannelMediaFetch; isPublicUrl?: UrlPublicCheck } = {}): Promise<void> {
  const channel = confirmedChannel(rec);
  if (!channel) { rec.note('No confirmed video channel — activity/media signal not fetched'); return; }
  const isPublic = opts.isPublicUrl ?? defaultIsPublicUrl;
  if (!(await isPublic(channel))) { rec.note('Media channel host is not public — skipped (SSRF guard)'); return; }
  // ATTACHED BY DEFAULT. This seam sat declared and empty, so every run logged "not
  // configured" and the media/activity signal was never gathered — while the pages a small
  // local business actually lives on (Facebook, Instagram) are exactly the ones the governed
  // HTML fetch cannot read. The probe runs yt-dlp with NO credentials, so it sees what a
  // logged-out visitor sees and a login-walled page simply fails, which is the correct outcome.
  const fetchChannelMedia = opts.fetchChannelMedia ?? defaultChannelMediaFetch;
  try {
    const { count, urls } = await fetchChannelMedia(channel);
    rec.mediaCount = count;
    for (const url of (urls || []).slice(0, 2)) if (url) rec.mediaUrls.push(url);
    if (rec.mediaCount) rec.stamp('mediaUrls', 'yt-dlp (public channel)', channel);
    // Recency is not reliably available from a flat extract; leave mediaRecentDays null (honest).
  } catch { rec.note('media fetch failed for confirmed channel'); }
}
