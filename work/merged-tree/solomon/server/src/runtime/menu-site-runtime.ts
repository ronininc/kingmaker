// DIGITAL REAL ESTATE — the merchant's menu site, generated FROM the POS.
//
// The Clover snapshot is the source of truth. This renders the customer-facing
// menu deterministically from that snapshot, tracks the revision that was last
// published, and reports when the live site has drifted from the current menu —
// so "the website reflects the register" is a checkable fact, not a hope.
//
// Building is free and local. Publishing to a real domain needs the operator's
// own Cloudflare connection and is held at that gate, exactly like a live write.

import { createHash } from 'node:crypto';
import { getGovernanceStorage, isGovernanceStorageReady } from '../storage/db.js';
import type { CloverMenuItemSnapshot, CloverReadOnlySnapshot } from '../connectors/clover-readonly-connector.js';
import { getCloudflarePagesReadiness } from './cloudflare-pages-deployment.js';

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatPrice(priceCents?: number): string | null {
  if (priceCents === undefined || !Number.isFinite(priceCents)) return null;
  return `$${(priceCents / 100).toFixed(2)}`;
}

/** The items a customer should see: hidden items are excluded, stable order preserved. */
export function visibleMenuItems(snapshot: CloverReadOnlySnapshot): CloverMenuItemSnapshot[] {
  return (snapshot.items ?? []).filter((item) => item.hidden !== true && item.label?.trim());
}

/**
 * A stable fingerprint of the customer-facing menu (name + visible items + prices).
 * It is independent of when the site is generated, so an unchanged menu yields an
 * unchanged revision — that is what makes "is the site in sync?" answerable.
 */
export function menuSiteRevision(snapshot: CloverReadOnlySnapshot): string {
  const canonical = JSON.stringify({
    merchant: snapshot.merchantName ?? '',
    items: visibleMenuItems(snapshot).map((item) => ({ label: item.label, price: item.priceCents ?? null })),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** Build the deployable static menu site (self-contained HTML + machine-readable JSON). */
export function buildMenuSiteFiles(snapshot: CloverReadOnlySnapshot): Record<string, string> {
  const merchant = escapeHtml(snapshot.merchantName || 'Our Menu');
  const items = visibleMenuItems(snapshot);
  const rows = items.map((item) => {
    const price = formatPrice(item.priceCents);
    return `        <li class="item"><span class="name">${escapeHtml(item.label)}</span><span class="price">${price ? escapeHtml(price) : ''}</span></li>`;
  }).join('\n');
  const empty = '        <li class="item empty">Menu coming soon.</li>';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${merchant} — Menu</title>
<style>
  :root { color-scheme: light dark; --bg:#faf8f5; --fg:#1c1a17; --muted:#7a736a; --line:#e7e1d8; --accent:#b4632a; }
  @media (prefers-color-scheme: dark) { :root { --bg:#17150f; --fg:#f2ede4; --muted:#a49a8b; --line:#2c2820; --accent:#e08e4f; } }
  * { box-sizing: border-box; }
  body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:var(--bg); color:var(--fg); line-height:1.5; }
  main { max-width: 720px; margin: 0 auto; padding: 3rem 1.25rem 4rem; }
  header h1 { font-size: clamp(2rem, 6vw, 3rem); margin:0 0 .25rem; letter-spacing:-.02em; }
  header p { color:var(--muted); margin:0 0 2.5rem; }
  ul.menu { list-style:none; margin:0; padding:0; }
  li.item { display:flex; align-items:baseline; gap:1rem; padding:.85rem 0; border-bottom:1px solid var(--line); }
  li.item .name { flex:1; font-weight:600; }
  li.item .price { color:var(--accent); font-variant-numeric: tabular-nums; white-space:nowrap; }
  li.item.empty { color:var(--muted); border:none; }
  footer { margin-top:3rem; color:var(--muted); font-size:.8rem; }
</style>
</head>
<body>
  <main>
    <header>
      <h1>${merchant}</h1>
      <p>Our menu</p>
    </header>
    <ul class="menu">
${rows || empty}
    </ul>
    <footer>Menu synced from the register.</footer>
  </main>
</body>
</html>
`;
  const menuJson = JSON.stringify({
    merchant: snapshot.merchantName ?? '',
    revision: menuSiteRevision(snapshot),
    items: items.map((item) => ({ name: item.label, priceCents: item.priceCents ?? null, itemId: item.itemId ?? null })),
  }, null, 2);
  return { 'public/index.html': html, 'public/menu.json': `${menuJson}\n` };
}

// ── Per-tenant published-site record (for POS sync detection) ─────────────────

export interface MenuSitePublishRecord { tenantId: string; projectId: string; revision: string; deploymentUrl: string | null; publishedAt: string; }

let initialized = false;
function ensureStore(): boolean {
  if (!isGovernanceStorageReady()) return false;
  if (initialized) return true;
  getGovernanceStorage().write('menuSite.init', (db) => db.exec(`CREATE TABLE IF NOT EXISTS menu_site_publications (
    tenantId TEXT PRIMARY KEY, projectId TEXT NOT NULL, revision TEXT NOT NULL, deploymentUrl TEXT, publishedAt TEXT NOT NULL
  );`));
  initialized = true;
  return true;
}

/** Record that a menu-site revision was actually published — never called for a build alone. */
export function recordMenuSitePublish(tenantId: string, input: { projectId: string; revision: string; deploymentUrl?: string | null }): void {
  if (!ensureStore()) return;
  getGovernanceStorage().write('menuSite.recordPublish', (db) => db.prepare('INSERT OR REPLACE INTO menu_site_publications (tenantId, projectId, revision, deploymentUrl, publishedAt) VALUES (?,?,?,?,?)').run(tenantId, input.projectId, input.revision, input.deploymentUrl ?? null, new Date().toISOString()));
}

export function getMenuSitePublishRecord(tenantId: string): MenuSitePublishRecord | null {
  if (!ensureStore()) return null;
  const row = getGovernanceStorage().read('menuSite.getPublish', (db) => db.prepare('SELECT tenantId, projectId, revision, deploymentUrl, publishedAt FROM menu_site_publications WHERE tenantId = ?').get(tenantId)) as MenuSitePublishRecord | undefined;
  return row ?? null;
}

export interface MenuSiteSyncStatus { published: boolean; inSync: boolean; currentRevision: string; publishedRevision: string | null; publishedUrl: string | null; visibleItemCount: number; }

/** Is the published site current with the menu Solomon last read? */
export function menuSiteSyncStatus(tenantId: string, snapshot: CloverReadOnlySnapshot): MenuSiteSyncStatus {
  const currentRevision = menuSiteRevision(snapshot);
  const record = getMenuSitePublishRecord(tenantId);
  return {
    published: Boolean(record),
    inSync: Boolean(record) && record!.revision === currentRevision,
    currentRevision,
    publishedRevision: record?.revision ?? null,
    publishedUrl: record?.deploymentUrl ?? null,
    visibleItemCount: visibleMenuItems(snapshot).length,
  };
}

export interface MenuSiteBuild { projectId: string; revision: string; files: Record<string, string>; visibleItemCount: number; cloudflareReady: boolean; sync: MenuSiteSyncStatus; spoken: string; }

function projectIdFor(tenantId: string): string {
  const slug = String(tenantId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'menu';
  return `menu-site-${slug}`;
}

/**
 * Build the menu site from the tenant's current menu and report whether it can be
 * published now. Publishing to a live domain needs the operator's Cloudflare
 * connection; absent it, the site is built and HELD at that gate — never
 * pretended live.
 */
export function prepareMenuSitePublish(tenantId: string, snapshot: CloverReadOnlySnapshot, deps: { cloudflareReady?: boolean } = {}): MenuSiteBuild {
  const files = buildMenuSiteFiles(snapshot);
  const revision = menuSiteRevision(snapshot);
  const sync = menuSiteSyncStatus(tenantId, snapshot);
  // Injectable so tests never spawn wrangler; production reads the operator's real
  // Cloudflare connection.
  const cloudflareReady = deps.cloudflareReady ?? getCloudflarePagesReadiness().connected;
  const itemCount = visibleMenuItems(snapshot).length;
  const spoken = itemCount === 0
    ? 'There are no visible menu items to publish yet. Read your menu first, then I will build the site.'
    : cloudflareReady
      ? `Prepared your ${itemCount}-item menu-site specification (revision ${revision}). CodeGen still has to build and validate the artifact before Cloudflare can publish it.`
      : `Prepared your ${itemCount}-item menu-site specification (revision ${revision}). CodeGen still has to build and validate it; publishing also requires your Cloudflare connection. Nothing was published.`;
  return { projectId: projectIdFor(tenantId), revision, files, visibleItemCount: itemCount, cloudflareReady, sync, spoken };
}

/** Deterministic detection of a menu-site request: build/publish vs a sync check. */
export function isMenuSiteRequest(transcript: string): 'publish' | 'sync' | null {
  const t = String(transcript ?? '').toLowerCase();
  const aboutSite = /\bmenu\s*(?:site|website|web\s*page|page|online)\b/.test(t)
    || /\bwebsite\s*menu\b/.test(t)
    || (/\bmenu\b/.test(t) && /\b(site|website|web\s*page|online)\b/.test(t));
  if (!aboutSite) return null;
  if (/\b(in\s*sync|up\s*to\s*date|match(?:es|ing)?|current|stale|out\s*of\s*date|drift(?:ed)?)\b/.test(t)) return 'sync';
  return 'publish';
}

/** Test seam: forget the init flag so a fresh test DB re-creates the table. */
export function __resetMenuSiteStore(): void { initialized = false; }
