// SPOKEN SITE RESOLVER — a site named by voice ("ronin inc", "Run and Inc. org" (STT for ronininc.org), "my Ronin Inc.
// CRM", "orosolu") resolved against the sites this Mac is actually signed into in Chrome (chromeSignedInHosts: host
// names only) plus the known web-service catalog (where-open.ts). Universal and data-driven: no per-brand code. Each
// candidate is a registrable domain; the spoken words are normalised (lowercase, no spaces/punctuation, "dot" and the
// TLD dropped, inc/ink/incorporated → inc, "and" → n) and scored by edit distance on the label and on its consonant
// skeleton (phonetic-ish). One clear winner opens; two close ones → one short question naming both. Pure apart from the
// injected host reader.
import { chromeSignedInHosts, registrableDomain } from './chrome-session-import.js';
import { webServices, type WebService } from './where-open.js';

export type SpokenSiteResolution =
  | { kind: 'match'; url: string; domain: string; label: string; score: number }
  | { kind: 'ambiguous'; options: Array<{ url: string; domain: string; label: string }> }
  | null;

export interface SpokenSiteDeps {
  /** Hosts Chrome holds cookies for on this Mac (chromeSignedInHosts). */
  signedInHosts?: () => string[];
  services?: () => readonly WebService[];
}

const CRM_SUFFIX_RX = /\s+(?:crm|admin|dashboard|back ?office|portal)$/;
const TLDS = 'com|org|net|io|ai|dev|app|co|us|biz|info|xyz';

/** "That's my Ronin Inc. CRM." → { words: 'ronin inc', wantsCrm: true }. */
export function spokenSiteWords(phrase: string): { words: string; wantsCrm: boolean } {
  let t = String(phrase ?? '').toLowerCase().replace(/[’']/g, '');
  t = t.replace(/\b(?:https?:\/\/|www\.)/g, ' ').replace(/[^a-z0-9. ]+/g, ' ').replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:(?:um+|uh+|ok(?:ay)?|so|yeah|yes|no)\s+)*/, '')
    .replace(/^(?:thats|that is|its|it is|i mean|i meant|open|go to|use|try|launch|pull up|bring up)\s+/, '')
    .replace(/^(?:up\s+)?(?:the|my|our)\s+/, '')
    .replace(/\s+(?:in|on) (?:google )?chrome$/, '')
    .replace(/\s+(?:website|web site|site|page|app|account)$/, '').trim();
  const wantsCrm = CRM_SUFFIX_RX.test(t) || /^(?:crm|admin)$/.test(t);
  t = t.replace(CRM_SUFFIX_RX, '').replace(new RegExp(`\\s+(?:dot\\s+)?(?:${TLDS})$`), '').replace(/\s+dot\s+/g, ' ').trim();
  return { words: t, wantsCrm };
}

/** Collapse spoken words into a comparable key: "run and inc" → "runninc", "ronin incorporated" → "ronininc". */
export function siteKey(words: string): string {
  return words.replace(/\b(?:incorporated|ink|inks|incs?)\b/g, 'inc').replace(/\band\b/g, 'n').replace(/\s+/g, '').replace(/[^a-z0-9]/g, '');
}
const skeleton = (k: string): string => k.replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1');

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** 0 = same, 1 = unrelated. */
export function siteDistance(spokenKey: string, label: string): number {
  if (!spokenKey || !label) return 1;
  if (spokenKey === label) return 0;
  const plain = lev(spokenKey, label) / Math.max(spokenKey.length, label.length);
  const sa = skeleton(spokenKey), sb = skeleton(label);
  const phon = sa && sb ? lev(sa, sb) / Math.max(sa.length, sb.length) : 1;
  return Math.min(plain, phon * 0.9 + 0.05);
}

interface Candidate { domain: string; label: string; hosts: Set<string>; services: WebService[] }

function candidates(deps: SpokenSiteDeps): Map<string, Candidate> {
  const out = new Map<string, Candidate>();
  const add = (host: string, service?: WebService) => {
    const h = host.toLowerCase().replace(/^\./, '');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return;
    const domain = registrableDomain(h);
    const label = domain.split('.')[0] ?? '';
    if (label.length < 3) return;
    const c = out.get(domain) ?? { domain, label, hosts: new Set<string>(), services: [] };
    c.hosts.add(h);
    if (service && !c.services.includes(service)) c.services.push(service);
    out.set(domain, c);
  };
  for (const s of (deps.services ?? webServices)()) for (const h of s.hosts) add(h, s);
  let signed: string[] = [];
  try { signed = (deps.signedInHosts ?? defaultSignedInHosts)(); } catch { signed = []; }
  for (const h of signed) add(h);
  return out;
}

function isCrmService(s: WebService): boolean { return /crm/i.test(s.id) || /crm/i.test(s.name) || /^\/admin/.test(s.pathPrefix ?? ''); }

function urlFor(c: Candidate, wantsCrm: boolean): string {
  const crm = c.services.find(isCrmService);
  if (wantsCrm) {
    if (crm) return crm.webUrl;
    const sub = [...c.hosts].find((h) => /^(?:crm|admin|app|dashboard)\./.test(h));
    if (sub) return `https://${sub}/`;
  }
  // A known service opens its web app (crm.orosolu.org); a CRM living under a path of a public site (ronininc.org/admin)
  // opens the site root unless the CRM itself was asked for.
  const svc = c.services[0];
  if (svc) return svc.pathPrefix ? `https://${svc.hosts[0]}/` : svc.webUrl;
  if (c.hosts.has(`www.${c.domain}`)) return `https://www.${c.domain}/`;
  if (c.hosts.has(c.domain)) return `https://${c.domain}/`;
  const sub = [...c.hosts].sort((x, y) => x.length - y.length)[0];
  return `https://${sub ?? c.domain}/`;
}

const MATCH_MAX = 0.3;
const AMBIGUOUS_GAP = 0.06;

/** The site a spoken phrase names, among the signed-in and known sites. Null = nothing close (ask as before). */
export function resolveSpokenSite(phrase: string, deps: SpokenSiteDeps = {}): SpokenSiteResolution {
  const { words, wantsCrm } = spokenSiteWords(phrase);
  const key = siteKey(words);
  if (key.length < 3 || words.split(' ').length > 5) return null;
  const scored = [...candidates(deps).values()]
    .map((c) => ({ c, d: siteDistance(key, c.label) }))
    .filter((x) => x.d <= MATCH_MAX || x.c.label.startsWith(key))
    .sort((a, b) => a.d - b.d || a.c.label.length - b.c.label.length);
  // A bare prefix of two or more sites ("midnight" → midnighttaco, midnightcafe) is a question, not a guess.
  const prefixed = scored.filter((x) => x.c.label !== key && x.c.label.startsWith(key));
  if (prefixed.length >= 2 && !scored.some((x) => x.d === 0)) {
    return { kind: 'ambiguous', options: prefixed.slice(0, 2).map(({ c }) => ({ url: urlFor(c, wantsCrm), domain: c.domain, label: c.label })) };
  }
  if (!scored.length) return null;
  const [best, second] = scored;
  if (second && best.d > 0 && second.d - best.d < AMBIGUOUS_GAP) {
    return { kind: 'ambiguous', options: [best, second].map(({ c }) => ({ url: urlFor(c, wantsCrm), domain: c.domain, label: c.label })) };
  }
  return { kind: 'match', url: urlFor(best.c, wantsCrm), domain: best.c.domain, label: best.c.label, score: best.d };
}

// Chrome's host list, read at most once a minute (a temp copy of the Cookies DB; host names only).
let cache: { at: number; hosts: string[] } | null = null;
function defaultSignedInHosts(): string[] {
  if (process.env.SOLOMON_SPOKEN_SITE_CHROME_HOSTS === '0') return [];
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return cache.hosts;
  let hosts: string[] = [];
  try { hosts = chromeSignedInHosts(); } catch { hosts = []; }
  cache = { at: now, hosts };
  return hosts;
}
