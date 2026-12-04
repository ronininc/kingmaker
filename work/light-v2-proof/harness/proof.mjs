// proof.mjs — the light-runtime v2 serve proof, driven in headless Chromium (Puppeteer):
// load the wall from a CLEAN payload copy + temp state, let the in-tab seat verify + load the
// model, ask a write-lane question THROUGH THE PAGE UI, then ask a governed-lane instruction
// (no engine running in the temp state → the fallback must say so, honestly). Everything the
// page shows is captured verbatim into proof-result.json + a screenshot.
import puppeteer from 'puppeteer';
import { writeFileSync } from 'node:fs';

const BASE = process.env.PROOF_BASE || 'http://127.0.0.1:8935';
const OUT = new URL('./proof-result.json', import.meta.url);
const result = { base: BASE, console: [], steps: {} };
const log = (m) => { console.log(m); result.console.push(m); };

const browser = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--mute-audio'],
});
const page = await browser.newPage();
page.on('console', (m) => log(`[page] ${m.type()}: ${m.text().slice(0, 300)}`));
page.on('pageerror', (e) => log(`[pageerror] ${String(e).slice(0, 300)}`));

const seatLine = () => page.evaluate(() => document.querySelector('.seatline')?.textContent?.trim() ?? null);
const cards = () => page.evaluate(() => [...document.querySelectorAll('.card')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
const waitFor = async (fn, what, timeoutMs) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 2000)); }
  throw new Error(`timeout waiting for: ${what}`);
};

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  result.steps.pageLoaded = await page.title();

  // 1) The seat: manifest → pin verification → in-tab load → registration (== readiness).
  const t0 = Date.now();
  await waitFor(async () => { const s = await seatLine(); return s && /READY|REFUSED|ERROR|UNAVAILABLE/i.test(s) ? s : null; }, 'seat terminal state', 420_000);
  result.steps.seatLine = await seatLine();
  result.steps.seatWaitMs = Date.now() - t0;
  log(`seat: ${result.steps.seatLine}`);

  // 2) A write-lane ask through the page's own ask box.
  await page.type('#ask-text', 'write one sentence about a taco truck in Phoenix');
  await page.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((b) => b.textContent === 'Ask')?.click(); });
  const t1 = Date.now();
  await waitFor(async () => { const cs = await cards(); return cs.some((c) => /ASK \d+/.test(c) && /DONE/.test(c)) ? cs : null; }, 'write-lane ask DONE', 420_000);
  result.steps.askWaitMs = Date.now() - t1;
  result.steps.cardsAfterWriteAsk = await cards();
  log(`write ask done in ${result.steps.askWaitMs} ms`);

  // 3) A governed-lane instruction: no engine runs in this temp state, so the native fallback
  //    must report ENGINE_NOT_RUNNING rather than dress up an answer.
  await page.type('#ask-text', 'email the finished summary to Yordi and charge the card on file');
  await page.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((b) => b.textContent === 'Ask')?.click(); });
  await waitFor(async () => { const cs = await cards(); return cs.some((c) => /ENGINE_NOT_RUNNING/.test(c)) ? cs : null; }, 'governed ask honest failure', 120_000);
  result.steps.cardsFinal = await cards();
  log('governed ask: ENGINE_NOT_RUNNING shown as required');

  await page.screenshot({ path: new URL('./proof-wall.png', import.meta.url).pathname, fullPage: true });
  result.ok = true;
} catch (e) {
  result.ok = false;
  result.error = String(e?.message ?? e);
  try { result.steps.seatLine = await seatLine(); result.steps.cards = await cards(); await page.screenshot({ path: new URL('./proof-wall.png', import.meta.url).pathname, fullPage: true }); } catch { /* capture what exists */ }
  log(`PROOF STOPPED: ${result.error}`);
} finally {
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  await browser.close();
}
console.log(result.ok ? 'PROOF OK' : 'PROOF INCOMPLETE');
