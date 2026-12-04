import puppeteer from 'puppeteer';
const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--mute-audio'] });
const page = await browser.newPage();
page.on('console', (m) => console.log(`[console] ${m.type()}: ${m.text().slice(0, 400)}`));
page.on('pageerror', (e) => console.log(`[pageerror] ${String(e).slice(0, 400)}`));
page.on('requestfailed', (r) => console.log(`[reqfail] ${r.url().slice(-80)} ${r.failure()?.errorText}`));
await page.goto(process.env.PROOF_BASE || 'http://127.0.0.1:8935', { waitUntil: 'domcontentloaded', timeout: 60000 });
for (let i = 0; i < 45; i++) {
  const s = await page.evaluate(() => document.querySelector('.seatline')?.textContent?.trim());
  console.log(`[${i * 2}s] seat: ${s}`);
  if (/READY|REFUSED|ERROR|UNAVAILABLE/i.test(s ?? '')) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const gpu = await page.evaluate(async () => {
  const out = { hasGpu: 'gpu' in navigator, crossOriginIsolated: window.crossOriginIsolated };
  try { const a = await navigator.gpu?.requestAdapter(); out.adapter = a ? 'adapter ok' : null; } catch (e) { out.adapterError = String(e).slice(0, 200); }
  return out;
});
console.log('env:', JSON.stringify(gpu));
await browser.close();
