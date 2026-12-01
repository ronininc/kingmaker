import { directCaptureSource } from './resolver-direct-source.mjs';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { initializeResolverMcp } from './resolver-window-mcp.mjs';

const run = promisify(execFile);
const pinnedLeaf = '7C46AC00FB169434B0C74C10AFBA16D43FFC4716';
const env = { PATH: '/usr/bin:/bin' };

function nextLine(iterator, { timeoutMs = 15_000, timeoutReason = "MEDIA_RESOLVER_WINDOW_ACK_TIMEOUT" } = {}) {
  let timeout;
  return Promise.race([
    iterator.next().then(({ value, done }) => {
      if (done) throw Error('MEDIA_RESOLVER_WINDOW_CHANNEL_CLOSED');
      return JSON.parse(value);
    }),
    new Promise((_, reject) => { timeout = setTimeout(() => reject(Error(timeoutReason)), timeoutMs); }),
  ]).finally(() => clearTimeout(timeout));
}

export async function startResolverBoundWindow({ root, state, bindingStore, binding, credential, source, record, verifyWrongVideo = false }) {
  const directory = join(state, 'proxy');
  await mkdir(directory, { mode: 0o700 });
  const bin = join(root, '..', 'bin');
  const helper = join(bin, 'kingmaker-resolver-owner');
  const obscura = join(bin, 'obscura');
  await run('/usr/bin/codesign', ['--verify', '--strict',
    `-R=identifier "org.ronininc.kingmaker.resolver-owner" and certificate leaf = H"${pinnedLeaf}"`, helper],
  { env, timeout: 5_000 });
  const admissions = JSON.parse(await readFile(join(bin, 'obscura-admission.json'), 'utf8'));
  for (const [name, executable] of [['obscura', obscura], ['obscura-worker', join(bin, 'obscura-worker')]]) {
    await run('/usr/bin/codesign', ['--verify', '--strict', `-R=certificate leaf = H"${pinnedLeaf}"`, executable],
      { env, timeout: 5_000 });
    const hash = createHash('sha256').update(await readFile(executable)).digest('hex');
    if (admissions[name]?.verdict !== 'pass' || admissions[name]?.target_sha256 !== hash ||
        admissions[name]?.counts?.high !== 0 || admissions[name]?.counts?.critical !== 0) {
      throw Error('MEDIA_RESOLVER_OBSCURA_PIN_MISMATCH');
    }
  }
  const openssl = (...args) => run('/usr/bin/openssl', args, { cwd: directory, env, timeout: 10_000 });
  await openssl('req', '-new', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
    '-subj', '/CN=Kingmaker isolated resolver CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.pem');
  await openssl('req', '-new', '-nodes', '-newkey', 'rsa:2048', '-subj', '/CN=' + new URL(source).hostname,
    '-keyout', 'leaf.key', '-out', 'leaf.csr');
  await writeFile(join(directory, 'extensions'), 'subjectAltName=DNS:' + new URL(source).hostname + '\nextendedKeyUsage=serverAuth\n', { mode: 0o600 });
  await openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key',
    '-CAcreateserial', '-days', '1', '-extfile', 'extensions', '-out', 'leaf.pem');
  const proxy = spawn(process.execPath, [join(root, 'lib', 'resolver-bound-proxy.mjs'),
    state, bindingStore, binding, source, helper, credential.socketPath, directory], {
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'], env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const proxyExit = new Promise(resolve => { proxy.once('close', resolve); proxy.once('error', resolve); });
  let mcp;
  let cleanup;
  const stop = () => cleanup ??= (async () => {
    proxy.stdin.destroy();
    proxy.kill();
    const force = setTimeout(() => proxy.kill('SIGKILL'), 2_000);
    try { await Promise.all([proxyExit, mcp?.close()]); } finally { clearTimeout(force); }
  })();
  proxy.stdin.on('error', () => { void stop(); });
  const lines = createInterface({ input: proxy.stdout });
  const replies = lines[Symbol.asyncIterator]();
  try {
    const pipe = proxy.stdio[3];
    await new Promise((resolve, reject) => {
      pipe.on('error', reject);
      pipe.end(credential.secret, resolve);
    }).finally(() => credential.secret.fill(0));
    const ack = await nextLine(replies);
    if (ack.binding !== binding || ack.event !== 'proxy-credential-binding-acknowledged' ||
        !Number.isInteger(ack.port) || ack.port < 1 || ack.port > 65535) throw Error('MEDIA_RESOLVER_PROXY_ACK_INVALID');
    await record({ event: ack.event, binding });
    mcp = await initializeResolverMcp({
      executable: obscura,
      // The Developer ID build has no JIT entitlement. Obscura otherwise stops
      // in V8 before MCP can initialize on the hardened runtime.
      args: ['--v8-flags=--jitless', '--storage-dir', directory, 'mcp', '--proxy', `http://127.0.0.1:${ack.port}`],
      env: { ...env, HOME: directory, SSL_CERT_FILE: join(directory, 'ca.pem') },
      binding, record, onExit: () => { void stop(); },
    });
    proxy.stdin.write(String(mcp.child.pid) + '\n');
    const attributed = await nextLine(replies);
    if (attributed.binding !== binding || attributed.event !== 'proxy-window-attribution-ready') {
      throw Error('MEDIA_RESOLVER_PROXY_WINDOW_BINDING_FAILED');
    }
    await record({ event: 'resolver-window-bound', binding });
    let mediaGrant;
    let mediaReceipt;
    void (async () => {
      for await (const line of replies) {
        const entry = JSON.parse(line);
        if (entry.binding !== binding) continue;
        if (entry.event === 'proxy-named-media-grant') {
          mediaGrant = entry.url;
          await record({ event: entry.event, binding });
        } else {
          if (entry.event === 'proxy-named-media-refused') mediaGrant = { reason: entry.reason };
          if (entry.event === 'proxy-verified-media') mediaReceipt = entry;
          await record(entry);
        }
      }
    })().catch(() => {});
    const waitFor = async current => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const value = current();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('MEDIA_RESOLVER_MEDIA_RECEIPT_MISSING');
    };
    return {
      stop,
      async capture({ videoId }) {
        const output = createInterface({ input: mcp.child.stdout });
        try {
          mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call',
            params: { name: 'browser_navigate', arguments: { url: source } } }) + '\n');
          const navigation = await nextLine(output[Symbol.asyncIterator](), {
            timeoutMs: 60_000, timeoutReason: 'MEDIA_RESOLVER_MCP_NAVIGATION_TIMEOUT',
          });
          if (navigation.id !== 2 || navigation.error || navigation.result?.isError) {
            const message = String(navigation.error?.message ?? navigation.result?.content?.[0]?.text ?? '');
            // Capture the diagnostic class only. The browser may include a URL or page data.
            const classes = ['proxy', 'dns', 'certificate', 'tls', 'timeout', 'private network',
              'connection', 'network', 'missing', 'unknown tool', 'invalid'];
            await record({ event: 'window-mcp-navigation-refused', binding,
              rpcCode: navigation.error?.code ?? null,
              diagnostic: message.replace(/https?:\/\/[^\s]+/g, "<url>").slice(0, 240),
              errorClasses: classes.filter(value => message.toLowerCase().includes(value)),
              tlsCodes: message.match(/\b(?:ERR_SSL_|TLSV1_ALERT_|SSL_ERROR_)[A-Z_]+\b/g) ?? [] });
            throw Error('MEDIA_RESOLVER_MCP_NAVIGATION_FAILED');
          }
          await record({ event: 'window-mcp-navigation-completed', binding });
          let captureFailure;
          let result;
          try {
            if (source !== directCaptureSource) {
              const grant = await waitFor(() => mediaGrant);
              if (typeof grant !== 'string') {
                throw Error(/^MEDIA_[A-Z0-9_]+$/.test(grant.reason) ? grant.reason : 'MEDIA_STREAM_UNAVAILABLE');
              }
              // The bound browser initiates the only media GET. The proxy only forwards the sealed grant.
              const expression = `(async()=>{const r=await fetch(${JSON.stringify(grant)});if(!r.ok)throw Error('media refused');return (await r.arrayBuffer()).byteLength})()`;
              mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call',
                params: { name: 'browser_evaluate', arguments: { expression } } }) + '\n');
              const media = await nextLine(output[Symbol.asyncIterator](), {
                  timeoutMs: 60_000, timeoutReason: 'MEDIA_RESOLVER_BOUND_MEDIA_FETCH_TIMEOUT',
                });
              if (media.id !== 4 || media.error || media.result?.isError) throw Error('MEDIA_RESOLVER_BOUND_MEDIA_FETCH_REFUSED');
            }
            const receipt = await waitFor(() => mediaReceipt);
            if (!/^[a-f0-9]{64}$/.test(receipt.sha256 ?? '')) throw Error('MEDIA_RESOLVER_CAPTURE_NOT_BOUND');
            const bytes = await readFile(join(directory, receipt.sha256 + '.mp4'));
            if (bytes.length !== receipt.bytes ||
                createHash('sha256').update(bytes).digest('hex') !== receipt.sha256) throw Error('MEDIA_RESOLVER_CAPTURE_NOT_BOUND');
            result = { bytes, sha256: receipt.sha256, videoId };
          } catch (error) {
            captureFailure = error;
            await record({ event: 'window-media-capture-refused', binding,
              reason: /^MEDIA_[A-Z0-9_]+$/.test(error.message) ? error.message : 'MEDIA_RESOLVER_CAPTURE_FAILED' });
          }
          if (verifyWrongVideo && source !== directCaptureSource) {
            const wrong = new URL(source);
            const current = wrong.searchParams.get('v');
            wrong.searchParams.set('v', (current[0] === 'A' ? 'B' : 'A') + current.slice(1));
            mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call',
              params: { name: 'browser_navigate', arguments: { url: wrong.href } } }) + '\n');
            const refusal = await nextLine(output[Symbol.asyncIterator]());
            if (refusal.id !== 3 || !refusal.result?.isError ||
                !/HTTP 403/.test(String(refusal.result.content?.[0]?.text ?? ''))) {
              throw Error('MEDIA_RESOLVER_WRONG_VIDEO_REFUSAL_MISSING');
            }
            await record({ event: 'window-wrong-video-refused', binding, status: 403 });
          }
          if (captureFailure) throw captureFailure;
          return result;
        } finally { output.close(); }
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
