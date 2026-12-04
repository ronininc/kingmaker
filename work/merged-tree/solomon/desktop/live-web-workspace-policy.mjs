// Narrow policy boundary for Solomon's embedded live website surface.
// The renderer may name a registered service and measured rectangle; it may not
// supply arbitrary remote URLs or grant a remote page Electron privileges.

export const LIVE_WEB_SERVICES = Object.freeze({
  gmail: Object.freeze({
    id: 'gmail',
    label: 'Gmail',
    startUrl: 'https://mail.google.com/mail/u/0/#inbox',
    partition: 'persist:solomon-live-gmail',
    allowedHosts: Object.freeze(['mail.google.com', 'accounts.google.com', 'myaccount.google.com']),
  }),
  shopify: Object.freeze({
    id: 'shopify',
    label: 'Shopify',
    startUrl: 'https://admin.shopify.com/',
    partition: 'persist:solomon-live-shopify',
    allowedHosts: Object.freeze(['admin.shopify.com', 'accounts.shopify.com', 'shopify.com']),
    allowedHostSuffixes: Object.freeze(['.myshopify.com', '.shopify.com']),
  }),
  // The operator's own CRM, live, as the pre-wake surface: the real ronininc.org ADMIN console (/admin/ —
  // pipeline, dropshipping, the full CRM) in its own persistent session (log in once), so the live CRM runs
  // inside Solomon instead of in Chrome. Not /m/ — that is the mobile field map, not the operator's console.
  // The CRM signs in on its own origin — no third-party identity host is needed or allowed.
  'ronin-crm': Object.freeze({
    id: 'ronin-crm',
    label: 'Ronin CRM',
    startUrl: 'https://www.ronininc.org/admin/',
    partition: 'persist:solomon-live-ronin-crm',
    allowedHosts: Object.freeze(['www.ronininc.org', 'ronininc.org']),
    // The pre-wake wall is the operator's working CRM: waking Solomon (or opening another live
    // site) HIDES this view instead of destroying it, so the page, scroll position and anything
    // half-typed are still there when Solomon goes back to sleep.
    retainWhenHidden: true,
  }),
  // The live GitHub page beside local work on a WORKFLOW pane (the CCTV pair). Private repos need the
  // operator's own login, so it is a persistent session they sign into once — never a token we hold.
  github: Object.freeze({
    id: 'github',
    label: 'GitHub',
    startUrl: 'https://github.com/',
    partition: 'persist:solomon-live-github',
    allowedHosts: Object.freeze(['github.com']),
  }),
});

const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * The page a service opens on, from a STRUCTURED target the renderer names — never a URL it supplies.
 * Only GitHub takes one: owner/repo, optionally a pull request number. Anything that does not validate
 * falls back to the registered start URL.
 */
export function liveWebDeepUrl(serviceValue, target) {
  const service = typeof serviceValue === 'string' ? liveWebService(serviceValue) : serviceValue;
  if (!service || service.id !== 'github' || !target || typeof target !== 'object') return null;
  const owner = String(target.owner ?? ''), repo = String(target.repo ?? '');
  if (!GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(repo) || /^\.+$/.test(repo)) return null;
  const pull = target.pull == null ? null : Number(target.pull);
  if (pull != null && !(Number.isInteger(pull) && pull > 0 && pull < 1e9)) return null;
  const url = `https://github.com/${owner}/${repo}${pull ? `/pull/${pull}` : ''}`;
  return liveWebUrlAllowed(service, url) ? url : null;
}

// API-key handoff pages. Opened ONLY by a backend key-handoff directive (never by the
// renderer), shown with the window's screen-capture shield up, and never driven by
// Solomon — the operator creates and copies the key. `keyHandoff` also lets the page's
// own copy button write the clipboard (reading it stays denied). Mirrors
// server/src/connectors/api-key-handoff-catalog.ts; the handoff test keeps them equal.
export const KEY_HANDOFF_LIVE_WEB_SERVICES = Object.freeze({
  'key-github': Object.freeze({
    id: 'key-github',
    label: 'GitHub key page',
    startUrl: 'https://github.com/settings/personal-access-tokens/new',
    partition: 'persist:solomon-key-github',
    allowedHosts: Object.freeze(['github.com']),
    keyHandoff: true,
  }),
  'key-stripe': Object.freeze({
    id: 'key-stripe',
    label: 'Stripe key page',
    startUrl: 'https://dashboard.stripe.com/apikeys',
    partition: 'persist:solomon-key-stripe',
    allowedHosts: Object.freeze(['dashboard.stripe.com']),
    keyHandoff: true,
  }),
  // The operator's own CRM admin, opened on its Connections tab (the admin routes tabs by
  // URL hash): Solomon & Kingmaker → "Issue Solomon token".
  'key-ronin-crm': Object.freeze({
    id: 'key-ronin-crm',
    label: 'Ronin CRM token page',
    startUrl: 'https://www.ronininc.org/admin/#connections',
    partition: 'persist:solomon-key-ronin-crm',
    allowedHosts: Object.freeze(['www.ronininc.org']),
    keyHandoff: true,
  }),
  // Kingmaker's approver seat: the same Connections card mints it (its own token, its own vault slot).
  'key-ronin-approver': Object.freeze({
    id: 'key-ronin-approver',
    label: 'Kingmaker approver token page',
    startUrl: 'https://www.ronininc.org/admin/#connections',
    partition: 'persist:solomon-key-ronin-approver',
    allowedHosts: Object.freeze(['www.ronininc.org']),
    keyHandoff: true,
  }),
  // Kingmaker's seeker seat: the same Connections card mints it (its own token, its own vault slot).
  'key-ronin-seeker': Object.freeze({
    id: 'key-ronin-seeker',
    label: 'Seeker token page',
    startUrl: 'https://www.ronininc.org/admin/#connections',
    partition: 'persist:solomon-key-ronin-seeker',
    allowedHosts: Object.freeze(['www.ronininc.org']),
    keyHandoff: true,
  }),
  // Kingmaker's local seat: the same Connections card mints it (its own token, its own vault slot).
  'key-ronin-local': Object.freeze({
    id: 'key-ronin-local',
    label: 'Kingmaker local token page',
    startUrl: 'https://www.ronininc.org/admin/#connections',
    partition: 'persist:solomon-key-ronin-local',
    allowedHosts: Object.freeze(['www.ronininc.org']),
    keyHandoff: true,
  }),
});

export function keyHandoffLiveWebService(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return KEY_HANDOFF_LIVE_WEB_SERVICES[id] ?? null;
}

export function liveWebService(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return LIVE_WEB_SERVICES[id] ?? null;
}

// The in-app BROWSE view: the ONE place any web page opens while Solomon owns the screen. Every
// link click, evidence "open original", and spoken "open <site>" / "search <x>" lands here instead
// of an OS browser. Private by construction: a non-persistent partition (no saved cookies, like the
// incognito window it replaces), sandboxed, and the same deny-all permissions/downloads as every
// live-web service. It follows links across any https host — it is a browser — but never http,
// never credentials-in-URL, never a non-web scheme. Built only in main from a vetted URL.
export const BROWSE_LIVE_WEB_PARTITION = 'solomon-live-browse';
export function browseLiveWebUrl(value) {
  let raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol === 'http:') parsed.protocol = 'https:';
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) return null;
  // No local network through the in-app browser: an IP literal (WHATWG URL has already normalised
  // 0x7f.1 / 017.0.0.1 / 2130706433 forms to dotted decimal) or a local-only name is refused.
  const host = parsed.hostname.toLowerCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':')) return null;
  if (/(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/.test(host)) return null;
  return parsed.toString();
}
export function browseLiveWebService(value) {
  const startUrl = browseLiveWebUrl(value);
  if (!startUrl) return null;
  return Object.freeze({
    id: 'browse',
    label: new URL(startUrl).hostname,
    startUrl,
    partition: BROWSE_LIVE_WEB_PARTITION,
    allowedHosts: Object.freeze([]),
    anyHttpsHost: true,
  });
}

export function liveWebUrlAllowed(serviceValue, urlValue) {
  const service = typeof serviceValue === 'string' ? liveWebService(serviceValue) : serviceValue;
  if (!service || typeof urlValue !== 'string') return false;
  let parsed;
  try { parsed = new URL(urlValue); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  if (service.anyHttpsHost === true) return true;
  const host = parsed.hostname.toLowerCase();
  if (service.allowedHosts.includes(host)) return true;
  return (service.allowedHostSuffixes ?? []).some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export function boundedLiveWebRectangle(value, contentBounds) {
  if (!value || typeof value !== 'object' || !contentBounds || typeof contentBounds !== 'object') return null;
  const limitWidth = Math.max(1, Math.floor(Number(contentBounds.width) || 0));
  const limitHeight = Math.max(1, Math.floor(Number(contentBounds.height) || 0));
  const raw = ['x', 'y', 'width', 'height'].map((key) => Number(value[key]));
  if (!raw.every(Number.isFinite)) return null;
  const x = Math.max(0, Math.min(limitWidth - 1, Math.round(raw[0])));
  const y = Math.max(0, Math.min(limitHeight - 1, Math.round(raw[1])));
  const width = Math.max(1, Math.min(limitWidth - x, Math.round(raw[2])));
  const height = Math.max(1, Math.min(limitHeight - y, Math.round(raw[3])));
  if (width < 240 || height < 180) return null;
  return { x, y, width, height };
}

// Live-web views are SILENT and never LISTEN inside Solomon: microphone/camera ('media') and speech
// are always denied, for every registered service. Deny-by-default; the ONE allowance is a key-handoff
// page's own "copy" button writing the clipboard (reading it stays denied).
export const LIVE_WEB_DENIED_PERMISSIONS = Object.freeze(['media', 'speech', 'audioCapture', 'videoCapture', 'microphone', 'camera', 'speaker-selection', 'clipboard-read']);
export function liveWebPermissionAllowed(service, permission) {
  const name = String(permission || '');
  if (LIVE_WEB_DENIED_PERMISSIONS.includes(name)) return false;
  return service?.keyHandoff === true && name === 'clipboard-sanitized-write';
}

export function liveWebControlAllowed(value) {
  return ['back', 'forward', 'reload', 'focus'].includes(String(value || '').trim().toLowerCase());
}

/** True when hiding this service's live view should keep it alive (detached) rather than close it. */
export function liveWebRetainedWhenHidden(serviceValue) {
  const service = typeof serviceValue === 'string' ? liveWebService(serviceValue) : serviceValue;
  return service?.retainWhenHidden === true && service?.keyHandoff !== true;
}

/**
 * Whether the desktop pre-wake screen is the operator's live CRM. OPT-IN (operator, 2026-10-01, superseding
 * the 09-30 default-on rule): "Solomon plugs into the CRM. It's not supposed to get infected by it. It's a
 * standalone system" — a CRM is a skill package Solomon is pointed at, like Blender, never his idle screen.
 * SOLOMON_IDLE_LIVE_CRM=1 (also true/on/yes), from the shell environment or the runtime .env, turns the
 * wall on; anything else, including unset, keeps Solomon on his own console. The CRM stays one click away
 * on the engine bar.
 */
export function preWakeLiveCrmEnabled(idleSetting) {
  return /^(1|true|on|yes)$/i.test(String(idleSetting ?? '').trim());
}
