if (typeof importScripts === 'function') importScripts('helpers.js', 'update-handshake.js', 'web-read.js');
// What this connector can do beyond Google previews; the native host forwards it so Solomon knows.
const CAPABILITIES = ['web-read'];
const hosts = { gmail: 'mail.google.com', drive: 'drive.google.com', calendar: 'calendar.google.com' };
let busy = false;
function serviceUrl(service, account, query) {
  const auth = encodeURIComponent(account);
  if (service === 'gmail') return `https://mail.google.com/mail/u/0/?authuser=${auth}#search/${encodeURIComponent(query || 'newer_than:7d -in:trash')}`;
  if (service === 'drive') return query ? `https://drive.google.com/drive/u/0/search?q=${encodeURIComponent(query)}&authuser=${auth}` : `https://drive.google.com/drive/u/0/recent?authuser=${auth}`;
  return `https://calendar.google.com/calendar/u/0/r/agenda?authuser=${auth}`;
}
// Runs in an isolated world. Reads rendered UI only; no cookies, tokens, hidden
// app stores, arbitrary evaluation, clicks, form submission or content scripts on
// accounts.google.com. Account must be visible in Google's own account control.
function snapshot(service, account, query) {
  const host = { gmail: 'mail.google.com', drive: 'drive.google.com', calendar: 'calendar.google.com' }[service];
  if (location.hostname !== host) return { service, state: 'BLOCKED', reason: 'Google requires sign-in or verification.' };
  const controls = [...document.querySelectorAll('[aria-label], [data-tooltip], [title]')];
  const accountControl = controls.find(el => {
    const text = [el.getAttribute('aria-label'), el.getAttribute('data-tooltip'), el.getAttribute('title')].join(' ');
    const emails = text.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || [];
    return /Google Account/i.test(text) && emails.includes(account.toLowerCase()) && el.getClientRects().length;
  });
  if (!accountControl) return { service, state: 'BLOCKED', reason: 'The signed-in account could not be verified from Google’s account control.' };
  if (service === 'gmail') {
    const expected = query || 'newer_than:7d -in:trash';
    const search = [...document.querySelectorAll('input[aria-label="Search mail"]')].find(el => el.getClientRects().length)?.value;
    // Gmail's current UI can show a populated search result list while the
    // search box remains empty. This is a fresh job-owned tab: require BOTH its
    // exact search route and rendered Search results title before accepting it.
    let route = '';
    try { route = decodeURIComponent(location.hash.replace(/^#search\//, '').replace(/\+/g, ' ')); } catch { /* malformed route */ }
    const routedSearch = !search && location.hash.startsWith('#search/') && route === expected && /^Search results\s*[-–]/i.test(document.title);
    if (search !== expected && !routedSearch) return { service, state: 'BLOCKED', reason: 'Gmail has not displayed the requested search yet.' };
  }
  if (service === 'drive' && query && document.querySelector('input[aria-label="Search in Drive"]')?.value !== query) return { service, state: 'BLOCKED', reason: 'Drive has not displayed the requested search yet.' };
  const main = document.querySelector('[role="main"], main');
  if (!main) return { service, state: 'BLOCKED', reason: 'Google has not rendered its content yet.' };
  let lines;
  if (service === 'gmail' || service === 'drive') {
    let entries = [...main.querySelectorAll('[role="row"]')];
    // Drive's grid view has one wrapping row containing many file cards.
    if (service === 'drive' && entries.length === 1) entries = [...main.querySelectorAll('[role="gridcell"][aria-label]')];
    lines = entries.filter(el => el.getClientRects().length && el.innerText.trim()).map(el => el.innerText.replace(/More actions/g,'').replace(/\s+/g,' ').trim());
    if (!lines.length) {
      const text = main.innerText.trim();
      if (/no (?:conversations|results|files)|haven.t .*files|nothing here/i.test(text)) lines = [text.slice(0,700)];
      else return { service, state: 'BLOCKED', reason: 'The result list could not be read; no entries were assumed.' };
    }
  } else {
    const heading = main.innerText.split('\n')[0].trim();
    lines = [...main.querySelectorAll('[role="row"]')].filter(el => el.getClientRects().length && el.innerText.split('\n').length > 2).map(el => el.innerText.replace(/\s+/g,' ').trim());
    if (!lines.length && !/no events/i.test(main.innerText)) return { service, state: 'BLOCKED', reason: 'Calendar has not displayed readable schedule entries yet.' };
    if (query) {
      // Each row includes the event date/time. Do not add nearby, unrelated
      // client events to a filtered result.
      lines = lines.filter(line => line.toLowerCase().includes(query.toLowerCase()));
      if (!lines.length) lines = ['No literal match in the currently displayed schedule. Other dates were not searched.'];
    }
    lines.unshift(heading);
  }
  return { service, account, state: 'READ', url: location.href, title: document.title, lines: lines.slice(0,12).map(s=>s.slice(0,700)) };
}
async function readPage(service, account, query) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url: serviceUrl(service, account, query), active: false });
    let result = { service, state: 'BLOCKED', reason: 'Google page did not finish loading.' };
    const until = Date.now() + 24000;
    while (Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 800));
      const current = await chrome.tabs.get(tab.id);
      if (current.url && new URL(current.url).hostname !== hosts[service]) return { service, state: 'BLOCKED', reason: 'Google requires sign-in or verification. Complete that directly in Google.' };
      // Account, route and rendered-list checks below establish readiness.
      // Background images/analytics can keep a usable page loading indefinitely.
      let values;
      try { values = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: snapshot, args: [service, account, query] }); }
      catch { continue; } // A new tab may not yet have an injectable document.
      result = values[0]?.result ?? result;
      if (result.state === 'READ') return result;
    }
    return result;
  } catch { return { service, state: 'BLOCKED', reason: 'Chrome could not read this Google page.' }; }
  finally { if (tab?.id) await Promise.race([chrome.tabs.remove(tab.id).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]); }
}
async function executeJob(job) {
  const { account } = await chrome.storage.local.get('account');
  if (busy || reloading || !account || job?.account !== account || !Array.isArray(job.services) || !job.services.length || job.services.length > 3 || new Set(job.services).size !== job.services.length || job.services.some(s => !Object.hasOwn(hosts,s)) || typeof job.query !== 'string' || job.query.length > 200) throw new Error('Invalid job');
  busy = true;
  try { return await Promise.all(job.services.map(service => readPage(service, account, job.query))); }
  finally { busy = false; }
}
let nativePort = null;
let retry = null;
// UPDATE HANDSHAKE (update-handshake.js). The app keeps this unpacked folder current on disk and the
// native host reports the version there. A newer one is picked up by reloading this extension (Chrome
// re-reads an unpacked folder on reload) at a quiet moment: once per version, never mid-job, never into
// new access — that one needs the owner's click in Chrome, and the app says where to click.
let diskUpdate = null;
let jobsInFlight = 0;
let reloading = false;
async function considerReload() {
  if (!diskUpdate || reloading || typeof solomonReloadDecision !== 'function') return;
  const manifest = chrome.runtime.getManifest();
  const { reloadAttempt } = await chrome.storage.local.get('reloadAttempt');
  const decision = solomonReloadDecision({
    running: manifest.version, disk: diskUpdate.version,
    runningAccess: solomonManifestAccess(manifest), diskAccess: diskUpdate.access,
    busy: busy || (typeof helperBusy !== 'undefined' && helperBusy) || (typeof webBusy !== 'undefined' && webBusy) || jobsInFlight > 0,
    attempted: reloadAttempt?.version ?? null,
  });
  if (decision.reason === 'NEW_ACCESS' || decision.reason === 'ALREADY_TRIED') {
    await chrome.storage.local.set({ updateNotice: `Solomon put version ${diskUpdate.version} on disk. In Manage Extensions, press the reload arrow on Solomon Chrome Connector${decision.reason === 'NEW_ACCESS' ? ' and allow the new access Chrome asks for' : ''}.` });
  } else if (decision.reason === 'CURRENT') await chrome.storage.local.remove('updateNotice');
  if (!decision.reload || reloading) return;
  reloading = true; // from here no new job is accepted
  await chrome.storage.local.set({ reloadAttempt: { version: diskUpdate.version, from: manifest.version, at: Date.now() } });
  chrome.runtime.reload();
}
async function nativeStatus(connected, reason = '') {
  await chrome.storage.local.set({ nativeStatus: { connected, reason, at: Date.now() } });
}
async function connectNative() {
  if (nativePort) return;
  const { account, helpers = [] } = await chrome.storage.local.get(['account', 'helpers']);
  if (!account || nativePort) return;
  try {
    const port = chrome.runtime.connectNative('com.ronin.solomon');
    nativePort = port;
    port.onMessage.addListener(message => {
      if (nativePort !== port) return;
      if (message.kind === 'status') void nativeStatus(message.connected === true, message.reason || '');
      if (message.kind === 'disk-version' && typeof message.version === 'string') {
        // An access list that is missing or oversized is unknown access: the handshake then never self-reloads.
        diskUpdate = { version: message.version, access: Array.isArray(message.access) && message.access.length <= 256 ? message.access.filter(a => typeof a === 'string') : null };
        void considerReload();
      }
      if (message.kind === 'brain-run') {
        jobsInFlight += 1;
        const run = reloading ? Promise.resolve({ ok: false, reason: 'Solomon Chrome Connector is updating. Ask again in a moment.' }) : runBrowserHelper(message.job);
        run.then(result => { if (nativePort === port) port.postMessage({ kind: 'brain-result', id: message.job.id, result }); })
          .finally(() => { jobsInFlight -= 1; void considerReload(); });
      }
      if (message.kind === 'web-read') {
        jobsInFlight += 1;
        const run = reloading ? Promise.resolve({ state: 'BLOCKED', reason: 'Solomon Chrome Connector is updating. Ask again in a moment.' }) : runWebRead(message.job);
        run.catch(() => ({ state: 'BLOCKED', reason: 'Chrome could not read this page.' }))
          .then(page => { if (nativePort === port) port.postMessage({ kind: 'web-result', id: message.job?.id, page }); })
          .finally(() => { jobsInFlight -= 1; void considerReload(); });
      }
      if (message.kind === 'google-read') {
        jobsInFlight += 1;
        executeJob(message.job).catch(() => (message.job?.services || []).map(service => ({ service, state: 'BLOCKED', reason: 'Chrome reader is busy or the request is invalid.' })))
          .then(pages => { if (nativePort === port) port.postMessage({ kind: 'result', id: message.job.id, pages }); })
          .finally(() => { jobsInFlight -= 1; void considerReload(); });
      }
    });
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError?.message;
      if (nativePort !== port) return;
      nativePort = null;
      void nativeStatus(false, error ? 'Desktop bridge unavailable. Run Solomon Chrome setup, then Connect.' : 'Desktop bridge disconnected. Reconnecting.');
      retry = setTimeout(() => void connectNative(), 10000);
    });
    port.postMessage({ kind: 'connect', account, helpers, version: chrome.runtime.getManifest().version, capabilities: CAPABILITIES });
  } catch {
    nativePort = null;
    void nativeStatus(false, 'Desktop bridge unavailable. Run Solomon Chrome setup.');
  }
}
function disconnectNative() {
  clearTimeout(retry);
  const port = nativePort; nativePort = null;
  if (port) port.disconnect();
  void nativeStatus(false, 'Disconnected.');
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  // Connection controls only come from this extension's own popup.
  if (!sender.tab && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup.html')) {
    if (message?.kind === 'connect') { disconnectNative(); void connectNative(); respond({ ok: true }); return false; }
    if (message?.kind === 'disconnect') { disconnectNative(); respond({ ok: true }); return false; }
  }
  if (!sender.tab?.url || !['http://127.0.0.1:3001', 'http://localhost:3001'].includes(new URL(sender.tab.url).origin) || message?.kind !== 'google-read') return false;
  executeJob(message.job).then(respond).catch(() => respond([]));
  return true;
});
chrome.runtime.onStartup?.addListener(() => void connectNative());
chrome.runtime.onInstalled?.addListener(() => void connectNative());
if (chrome.runtime.connectNative) void connectNative();
