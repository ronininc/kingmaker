// debug-mic.mjs — isolate the Phase B mic failure: what does getUserMedia do with the
// fake device in this Chromium, and what state does the voice module land in?
import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const HP = '/home/hatch/workspace/kingmaker-4.4/work/voice-proof';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { failedRequests: [], log: [] };
const log = (m) => { console.log(m); out.log.push(m); };

const server = spawn('node', [`${HP}/harness/server-runner.mjs`], {
  env: { ...process.env, VOICE_PROOF_PORT: '8943', VOICE_PROOF_STATE: `${HP}/state`, VOICE_PROOF_MODELS: `${HP}/voice-models` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => log(`[server] ${String(d).trim()}`));
try {
  for (let i = 0; i < 30; i++) { try { const r = await fetch('http://127.0.0.1:8943/state'); if (r.ok) break; } catch { /* wait */ } await sleep(1000); }
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--mute-audio',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${HP}/results/spoken-ask.wav`],
  });
  const page = await browser.newPage();
  page.on('response', (r) => { if (r.status() >= 400) out.failedRequests.push(`${r.status()} ${r.url()}`); });
  page.on('console', (m) => log(`[console] ${m.type()}: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => log(`[pageerror] ${String(e).slice(0, 300)}`));
  await page.goto('http://127.0.0.1:8943', { waitUntil: 'domcontentloaded', timeout: 60_000 });

  const probe = await page.evaluate(async () => {
    const res = { hasGUM: Boolean(navigator.mediaDevices?.getUserMedia), hasMR: typeof MediaRecorder !== 'undefined' };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      res.gum = 'ok';
      res.tracks = stream.getTracks().map((t) => ({ kind: t.kind, label: t.label, state: t.readyState }));
      try {
        const rec = new MediaRecorder(stream);
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data.size); };
        const stopped = new Promise((r) => { rec.onstop = r; });
        rec.start();
        await new Promise((r) => setTimeout(r, 3000));
        rec.stop();
        await stopped;
        res.record = { state: rec.state, mimeType: rec.mimeType, chunks };
      } catch (e) { res.recordError = `${e.name}: ${e.message}`; }
      stream.getTracks().forEach((t) => t.stop());
    } catch (e) { res.gumError = `${e.name}: ${e.message}`; }
    return res;
  });
  log(`probe: ${JSON.stringify(probe)}`);

  // Now the real button.
  for (let i = 0; i < 60; i++) {
    const ready = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask/.test(x.textContent));
      return b && !b.disabled;
    });
    if (ready) break;
    await sleep(2000);
  }
  await page.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask/.test(x.textContent))?.click(); });
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    const line = await page.evaluate(() => document.querySelector('.voicebar')?.textContent?.trim());
    log(`voice[${i}]: ${line}`);
    if (/LISTENING|FAILED/.test(line ?? '')) break;
  }
  await page.screenshot({ path: `${HP}/results/debug-mic.png`, fullPage: true });
  await browser.close();
} catch (e) {
  log(`DEBUG FAILED: ${String(e?.stack ?? e).slice(0, 600)}`);
} finally {
  server.kill();
  writeFileSync(`${HP}/results/debug-mic.json`, JSON.stringify(out, null, 2));
}
