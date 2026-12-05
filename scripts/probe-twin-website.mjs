import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const directory = process.argv[2];
const mime = { 'index.html': 'text/html', 'site.css': 'text/css', 'helix.js': 'text/javascript',
  'anime.esm.min.js': 'text/javascript' };
const server = createServer(async (request, response) => {
  if (request.url === '/favicon.ico') { response.writeHead(204).end(); return; }
  const file = request.url === '/' ? 'index.html' : request.url.slice(1);
  if (!Object.hasOwn(mime, file)) { response.writeHead(404).end(); return; }
  try { response.writeHead(200, { 'Content-Type': mime[file] }).end(await readFile(join(directory, file))); }
  catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'km-anime-chrome-'));
const browser = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless', '--disable-background-networking', '--disable-component-update', '--disable-sync',
  '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--window-size=1360,820',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore' });
let socket;
try {
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    try { [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n'); }
    catch { await sleep(100); }
  }
  if (!port) throw Error('CHROME_DEBUG_PORT_MISSING');
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  const requests = new Set();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry?.reject(Error(message.error.message));
      else entry?.resolve(message.result);
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(arg => arg.value).join(' '));
    if (message.method === 'Network.requestWillBeSent') requests.add(message.params.request.url);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const next = ++id;
    pending.set(next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: origin + '/' });
  const snapshots = [];
  for (let count = 1; count <= 2; count++) {
    await sleep(count === 1 ? 900 : 1600);
    const { result } = await send('Runtime.evaluate', { expression: `(() => {
      const canvas=document.querySelector('canvas'); return { title:document.title, rotation:Number(canvas.dataset.rotation),
        pixels:canvas.toDataURL() };
    })()`, returnByValue: true });
    const { pixels, ...frame } = result.value;
    const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = 'motion-' + count + '.png';
    await writeFile(join(directory, file), Buffer.from(image.data, 'base64'));
    snapshots.push({ ...frame, file, canvasSha256: createHash('sha256').update(pixels).digest('hex') });
  }
  const sha256 = createHash('sha256').update(await readFile(join(directory, 'anime.esm.min.js'))).digest('hex');
  if (errors.length || [...requests].some(url => !url.startsWith(origin + '/')) ||
    !requests.has(origin + '/anime.esm.min.js') ||
    !snapshots.every(frame => Number.isFinite(frame.rotation)) ||
    snapshots[0].rotation === snapshots[1].rotation || snapshots[0].canvasSha256 === snapshots[1].canvasSha256) {
    throw Error(JSON.stringify({ errors, requests: [...requests], snapshots }));
  }
  const receipt = { browser: 'Google Chrome', animationSha256: sha256, errors, externalRequests: [],
    requests: [...requests].map(url => new URL(url).pathname), snapshots };
  await writeFile(join(directory, 'motion-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt));
} finally {
  socket?.close();
  server.close();
  if (browser.exitCode === null) {
    const stopped = new Promise(resolve => browser.once('exit', resolve));
    browser.kill();
    await stopped;
  }
  await rm(profile, { recursive: true, force: true });
}
