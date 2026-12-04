// WEB READS (server: server/src/runtime/browser-web-bridge.ts). Solomon asks for ONE https page: a search
// results page, a GitHub search, or a page on a site the owner is already signed into. It opens in a
// background tab of this profile, is read as visible text and links once it has rendered, and the tab is
// closed. Read only: nothing is clicked, typed or submitted, no cookies or storage are read, and no page
// script is evaluated. A page asking for a password comes back SIGN_IN_REQUIRED: Solomon never types one.
const WEB_LIMITS = { text: 16000, links: 80, linkText: 300, context: 600 };
// The native host refuses any message over 128 KB, so a result is trimmed to fit well under it.
const WEB_MAX_BYTES = 110 * 1024;
let webBusy = false;

function webPrivateHost(host) {
  if (host === 'localhost' || /\.(?:localhost|local|internal|lan|home|arpa)$/.test(host) || host.startsWith('[')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}
function webJobUrl(job) {
  if (!job || typeof job.id !== 'string' || typeof job.url !== 'string' || job.url.length > 2048 || !['search', 'platform', 'page'].includes(job.purpose)) return null;
  let url;
  try { url = new URL(job.url); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || webPrivateHost(url.hostname)) return null;
  return url;
}

// Runs in an isolated world inside the page. Reads what is rendered; changes nothing.
function webSnapshot(limits) {
  const shown = el => { if (!el.getClientRects().length) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; };
  const main = document.querySelector('main, [role="main"]');
  const root = main && (main.innerText || '').trim().length > 200 ? main : document.body;
  if (!root) return { state: 'BLOCKED', reason: 'The page has no readable body yet.' };
  const text = (root.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  const password = [...document.querySelectorAll('input[type="password"]')].some(shown);
  if (password && text.length < 3000) return { state: 'SIGN_IN_REQUIRED', reason: 'The page is asking you to sign in. Sign in directly in Chrome; Solomon never types passwords.' };
  // The block a result link sits in (its title, URL line and snippet), stopping before it grows into the list.
  const blockOf = a => {
    let el = a, best = a;
    const own = (a.innerText || '').length;
    for (let i = 0; i < 6 && el.parentElement; i++) {
      el = el.parentElement;
      const len = (el.innerText || '').length;
      if (len > limits.context + 200) break;
      best = el;
      if (len > own + 80) break;
    }
    return best;
  };
  const seen = new Set();
  const links = [];
  for (const a of root.querySelectorAll('a[href]')) {
    if (links.length >= limits.links) break;
    const href = a.href;
    if (!/^https?:/i.test(href) || seen.has(href) || !shown(a)) continue;
    const heading = a.querySelector('h1, h2, h3, h4');
    const label = ((heading && heading.innerText) || a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!label) continue;
    seen.add(href);
    links.push({ href, text: label.slice(0, limits.linkText), context: (blockOf(a).innerText || '').replace(/\s+/g, ' ').trim().slice(0, limits.context) });
  }
  return { state: 'READ', url: location.href, title: (document.title || '').slice(0, 300), text: text.slice(0, limits.text), links, ready: document.readyState };
}

function fitWebPage(page) {
  const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const fitted = { ...page, links: [...(page.links || [])] };
  while (size(fitted) > WEB_MAX_BYTES && fitted.links.length) fitted.links = fitted.links.slice(0, Math.floor(fitted.links.length * 0.75));
  if (size(fitted) > WEB_MAX_BYTES) fitted.text = String(fitted.text || '').slice(0, 8000);
  return fitted;
}

async function runWebRead(job) {
  const url = webJobUrl(job);
  if (!url) return { state: 'BLOCKED', reason: 'The connector refused this address (https public pages only).' };
  if (webBusy) return { state: 'BLOCKED', reason: 'Chrome is already reading another page.' };
  webBusy = true;
  let tab;
  try {
    tab = await chrome.tabs.create({ url: url.href, active: false });
    const until = Date.now() + Math.max(3000, Math.min(Number(job.deadlineMs) || 20000, 25000));
    let last = null, previous = '', stable = 0, signIn = 0;
    await new Promise(r => setTimeout(r, 900));
    while (Date.now() < until) {
      const current = await chrome.tabs.get(tab.id);
      let host = '';
      try { host = new URL(current.url || current.pendingUrl || '').hostname; } catch { /* not navigated yet */ }
      if (host && webPrivateHost(host)) return { state: 'BLOCKED', reason: 'The page redirected to a local address; it was not read.' };
      let values;
      try { values = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: webSnapshot, args: [WEB_LIMITS] }); }
      catch { values = null; } // a new tab may not have an injectable document yet
      const snap = values && values[0] && values[0].result;
      if (snap && snap.state === 'SIGN_IN_REQUIRED') { if (++signIn >= 2) return snap; }
      else if (snap && snap.state === 'READ') {
        signIn = 0;
        last = snap;
        // Rendered = the same text and links on two reads in a row (client-rendered results settle late).
        const signature = `${snap.text.length}:${snap.links.length}`;
        stable = signature === previous ? stable + 1 : 0;
        previous = signature;
        if (stable >= 1 && snap.ready === 'complete' && (snap.text.length > 120 || snap.links.length)) break;
        if (stable >= 3 && (snap.text.length > 120 || snap.links.length)) break;
      }
      await new Promise(r => setTimeout(r, 700));
    }
    if (!last) return { state: 'BLOCKED', reason: 'The page did not render readable content in time.' };
    const { ready, ...page } = last;
    return fitWebPage(page);
  } catch {
    return { state: 'BLOCKED', reason: 'Chrome could not open or read this page.' };
  } finally {
    webBusy = false;
    if (tab && tab.id) await Promise.race([chrome.tabs.remove(tab.id).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]);
  }
}
