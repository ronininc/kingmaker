// lib/kingmaker.mjs — Kingmaker's entry (the app and bin/kingmaker start here). It checks that the whole payload is on
// this Mac (lib/payload.mjs) BEFORE any of Kingmaker loads, because a missing file would otherwise stop the process while
// it is still loading, with an error no owner can act on (0.2.6: a red icon). Then it hands over to lib/cli.mjs.
// Imports nothing but lib/payload.mjs and Node built-ins.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkPayload, payloadProblem } from './payload.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const problem = payloadProblem(checkPayload(root));
if (problem) {
  console.error(`✗ ${problem}`);
  process.exit(78); // EX_CONFIG: the app shows the line above and stays down instead of restarting into the same crash
}
const { main } = await import(pathToFileURL(join(root, 'lib', 'cli.mjs')).href);
const args = process.argv.slice(2);
let resolverLauncher;
let closeResolverSession;
if (args[0] === '--launcher-resolver-session') {
  args.shift();
  const { Socket } = await import('node:net');
  const channel = new Socket({ fd: 3, readable: true, writable: true });
  channel.unref();
  const { mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { activateAndSuperviseMesh, createHeadscaleCli, headscalePaths, resolveHeadscaleBinary } = await import('./headscale.mjs');
  const { execFile, spawn } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const { createBundleIdentity } = await import('./armor-bundle.mjs');
  let startup;
  let authorized = false;
  let activeTransport;
  let disconnected = false;
  channel.on('error', () => { disconnected = true; });
  channel.on('close', () => {
    disconnected = true;
    void startup?.then(transport => transport.stop()).catch(() => {});
  });
  closeResolverSession = async () => {
    await startup?.then(transport => transport.stop()).catch(() => {});
    if (!channel.destroyed) {
      await new Promise(resolve => {
        channel.once('close', resolve);
        channel.end(resolve);
      });
      channel.destroy();
    }
  };
  async function adapterCommand(command, fields, expected, failure, length = 1) {
    if (disconnected) throw Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_CLOSED');
    const deadline = setTimeout(() => channel.destroy(), 30_000);
    const reply = await new Promise((resolve, reject) => {
      const onClose = () => reject(Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_CLOSED'));
      channel.once('close', onClose);
      let frame = Buffer.alloc(0);
      const onData = data => {
        const next = Buffer.concat([frame, data]);
        frame.fill(0);
        frame = next;
        data.fill(0);
        if (frame.length < length && frame[0] === expected) return;
        channel.off('data', onData);
        channel.off('close', onClose);
        resolve(frame);
      };
      channel.on('data', onData);
      channel.write(JSON.stringify({ command, ...fields }) + '\n');
    }).finally(() => clearTimeout(deadline));
    if (reply.length !== length || reply[0] !== expected) { reply.fill(0); throw Error(failure); }
    return reply;
  }
  resolverLauncher = {
    record(entry) {
      if (!disconnected) channel.write(JSON.stringify(entry) + '\n');
    },
    startMesh({ bindingStore } = {}) {
      if (startup) throw Error('MEDIA_RESOLVER_MESH_SESSION_ALREADY_USED');
      startup = (async () => {
        channel.ref();
        if (!authorized) {
          channel.setTimeout(5_000, () => channel.destroy());
          const permission = await new Promise((resolve, reject) => {
            const onClose = () => reject(Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_CLOSED'));
            channel.once('close', onClose);
            channel.once('data', reply => {
              channel.off('close', onClose);
              resolve(reply);
            });
            channel.write(Buffer.from([1]));
          }).then(reply => {
            if (reply.length !== 1 || reply[0] !== 2) {
              throw Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_PROTOCOL');
            }
            return reply;
          }).finally(() => channel.setTimeout(0));
          permission.fill(0);
          authorized = true;
        }
        const stateDir = await mkdtemp('/private/tmp/km-provider-');
        let mesh;
        let receiver;
        let sentinel;
        let receiverExited;
        let enrollmentKey;
        const journal = receipt => {
          if (!disconnected) channel.write(JSON.stringify(receipt) + '\n');
        };
        let cleanup;
        const stop = () => cleanup ??= (async () => {
          enrollmentKey?.fill(0);
          await sentinel?.stop();
          if (receiver) {
            receiver.stdio[3]?.destroy();
            receiver.kill('SIGTERM');
            const force = setTimeout(() => receiver.kill('SIGKILL'), 3_000);
            await receiverExited;
            clearTimeout(force);
          }
          try {
            await mesh?.stop();
          } finally {
            await rm(stateDir, { recursive: true, force: true });
          }
          journal({ event: 'mesh-session-cleaned' });
        })();
        try {
          mesh = await activateAndSuperviseMesh({
            stateDir, env: { PATH: '/usr/bin:/bin' },
            onOriginEnrollment: key => { enrollmentKey = Buffer.from(key); },
            log: (event, { source, path, sha256, node, pid }) => {
              const receipt = JSON.stringify({ event, source, path, sha256, node, pid });
              if (!disconnected) channel.write(receipt + '\n');
            },
          });
          if (!mesh) throw Error('MEDIA_RESOLVER_HEADSCALE_BOOTSTRAP_FAILED');
          const health = await fetch('http://127.0.0.1:8080/health', { signal: AbortSignal.timeout(3_000) });
          if (!health.ok) throw Error('MEDIA_RESOLVER_HEADSCALE_CONTROL_HEALTH_FAILED');
          if (!disconnected) channel.write(JSON.stringify({ event: 'control-health', status: health.status }) + '\n');
          if (!enrollmentKey) throw Error('MEDIA_RESOLVER_MESH_ENROLLMENT_KEY_MISSING');
          const binary = process.env.KINGMAKER_LAUNCHER_RECEIVER;
          if (!binary) throw Error('MEDIA_RESOLVER_ENROLLMENT_RECEIVER_NOT_STAGED');
          await new Promise((resolve, reject) => {
            execFile('/usr/bin/codesign', ['--verify', '--strict',
              '-R=identifier "org.ronininc.kingmaker.mesh-receiver" and certificate leaf = H"7C46AC00FB169434B0C74C10AFBA16D43FFC4716"', binary],
            { timeout: 5_000 }, error => error ? reject(Error('MEDIA_RESOLVER_ENROLLMENT_RECEIVER_SIGNATURE')) : resolve());
          });
          journal({ event: 'receiver-pinned-signature-verified',
            sha256: createHash('sha256').update(await readFile(binary)).digest('hex') });

          if (disconnected) throw Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_CLOSED');
          const receiverState = join(stateDir, 'receiver');
          await mkdir(receiverState, { mode: 0o700 });
          receiver = spawn(binary, ['--state-dir', receiverState, '--control-url', 'http://127.0.0.1:8080',
            '--device-name', 'kingmaker-resolver', '--port', '38471', '--enroll'], {
            env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
          });
          const { createInterface } = await import('node:readline');
          const diagnostics = createInterface({ input: receiver.stderr });
          diagnostics.on('line', line => {
            const message = line.replace(/\b(?:tskey|nodekey|mkey|privkey|discokey)[-:][^\s"]+/gi, '[redacted key]')
              .replace(/\b[a-f0-9]{32,}\b/gi, '[redacted hex]').slice(0, 2048);
            if (message) journal({ event: 'mesh-receiver-stderr', message });
          });
          receiverExited = new Promise(resolve => {
            let spawnError;
            receiver.once('error', error => { spawnError = error.code; });
            receiver.once('close', (code, signal) => {
              journal({ event: 'mesh-receiver-exit', code, signal, spawnError });
              resolve();
            });
          });
          const keyPipe = receiver.stdio[4];
          try {
            await new Promise((resolve, reject) => {
              keyPipe.once('error', reject);
              keyPipe.end(enrollmentKey, resolve);
            });
          } finally {
            enrollmentKey.fill(0);
          }
          journal({ event: 'mesh-enrollment-delivered' });
          const lines = createInterface({ input: receiver.stdout });
          const enrolled = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('MEDIA_RESOLVER_MESH_ENROLLMENT_TIMEOUT')), 22_000);
            const settle = (callback, result) => { clearTimeout(timer); callback(result); };
            void receiverExited.then(() => settle(reject, Error('MEDIA_RESOLVER_MESH_ENROLLMENT_REFUSED')));
            lines.on('line', line => {
              const hashes = /^resolver receiver envelope request_sha256=([a-f0-9]{64}) response_sha256=([a-f0-9]{64})$/.exec(line);
              if (hashes) journal({ event: 'mesh-receiver-replied', requestSha256: hashes[1], replySha256: hashes[2] });
              const bound = /^resolver receiver bound address=(100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}):38471$/.exec(line);
              if (bound) settle(resolve, bound[1]);
            });
          });
          journal({ event: 'mesh-node-bound', address: enrolled, hostname: 'kingmaker-resolver', port: 38471 });
          if (disconnected) throw Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_CLOSED');
          let stoppingTransport;
          const transport = { address: enrolled, stop: () => stoppingTransport ??= (async () => {
            try {
              if (!disconnected) await adapterCommand('mesh.stop', {}, 10, 'MEDIA_RESOLVER_MESH_STOP_REFUSED');
            } finally {
              await stop();
            }
            if (!disconnected) journal({ event: 'mesh-stop-complete' });
            activeTransport = undefined;
            startup = undefined;
            channel.unref();
          })() };
          activeTransport = {
            transport,
            stateDir,
            receiver: {
              address: `http://${enrolled}:38471`,
              channel: receiver.stdio[3],
              binding: {
                window: 'kingmaker-resolver',
                stateDir: bindingStore ?? join(stateDir, 'bindings'),
                identity: createBundleIdentity(join(stateDir, 'relay-identity'), 'kingmaker-relay'),
              },
              stop: transport.stop,
            },
            async scan(bytes, kind, type, options) {
              if (!sentinel) {
                const { startResolverSentinel } = await import('./resolver-sentinel-session.mjs');
                sentinel = await startResolverSentinel(root);
              }
              return sentinel.scan(bytes, kind, type, options);
            },
          };
          return transport;
        } catch (error) {
          await stop();
          throw error;
        }
      })();
      return startup.catch(error => {
        startup = undefined;
        channel.unref();
        throw error;
      });
    },
    async startReceiver({ mesh }) {
      if (activeTransport?.transport !== mesh) throw Error('MEDIA_RESOLVER_RECEIVER_SESSION_INVALID');
      return activeTransport.receiver;
    },
    async startAdapter({ mesh, relayAddress }) {
      if (activeTransport?.transport !== mesh || activeTransport.receiver.address !== relayAddress) {
        throw Error('MEDIA_RESOLVER_ADAPTER_SESSION_INVALID');
      }
      const transport = activeTransport;
      const { stateDir } = transport;
      const assertCurrent = () => {
        if (activeTransport !== transport) throw Error('MEDIA_RESOLVER_ADAPTER_SESSION_INVALID');
      };
      const binary = resolveHeadscaleBinary({ env: {} });
      const configPath = headscalePaths(stateDir).config;
      const cli = createHeadscaleCli({ binary: binary.path, configPath, env: { PATH: '/usr/bin:/bin' } });
      const enrollmentFile = join(stateDir, 'adapter-enrollment');
      try {
        const key = await cli.createPreauthKey({ user: 'origin', minutes: 2 });
        await writeFile(enrollmentFile, key, { flag: 'wx', mode: 0o600 });
      } catch {
        throw Error('MEDIA_RESOLVER_ADAPTER_ENROLLMENT_PREPARATION_FAILED');
      }
      await adapterCommand('adapter.spawn', { address: new URL(relayAddress).host, enrollmentFile }, 5,
        'MEDIA_RESOLVER_LAUNCHER_ADAPTER_SPAWN_REFUSED');
      let stoppingAdapter;
      return {
        async issueOrRotate(window) {
          assertCurrent();
          if (stoppingAdapter || window !== transport.receiver.binding.window) throw Error('MEDIA_RESOLVER_ADAPTER_BINDING_INVALID');
          const frame = await adapterCommand('adapter.issue', {}, 7, 'MEDIA_RESOLVER_ADAPTER_STARTUP_OR_ISSUE_UNACKNOWLEDGED', 50);
          if (frame[1] !== 0x43) { frame.fill(0); throw Error('MEDIA_RESOLVER_ADAPTER_CREDENTIAL_FRAME_INVALID'); }
          const socketPath = `/private/tmp/km-adapter-${frame.subarray(2, 18).toString('hex')}/resolver-mesh/adapter.sock`;
          const secret = Buffer.from(frame.subarray(18));
          frame.fill(0);
          transport.credential?.fill(0);
          transport.credential = secret;
          const nodes = await new Promise((resolve, reject) => {
            execFile(binary.path, ['--config', configPath, 'nodes', 'list', '-o', 'json'],
              { env: { PATH: '/usr/bin:/bin' }, timeout: 5_000 }, (error, stdout) => {
                if (error) return reject(Error('MEDIA_RESOLVER_ADAPTER_NODE_LIST_FAILED'));
                try { resolve(JSON.parse(stdout)); } catch { reject(Error('MEDIA_RESOLVER_ADAPTER_NODE_LIST_FAILED')); }
              });
          });
          const node = nodes.find(item => item.name === 'kingmaker-adapter' || item.given_name === 'kingmaker-adapter');
          if (!node) throw Error('MEDIA_RESOLVER_ADAPTER_NODE_NOT_LISTED');
          resolverLauncher.record({ event: 'adapter-enrolled', hostname: 'kingmaker-adapter', addresses: node.ip_addresses });
          return { secret, socketPath };
        },
        async revokeBinding() {
          await this.stop();
        },
        stop() {
          assertCurrent();
          return stoppingAdapter ??= (async () => {
            transport.credential?.fill(0);
            transport.credential = undefined;
            if (!disconnected) await adapterCommand('adapter.stop', {}, 9, 'MEDIA_RESOLVER_ADAPTER_STOP_REFUSED');
          })();
        },
      };
    },
    async scanRelayBytes(bytes, kind, type, options) {
      return activeTransport.scan(bytes, kind, type, options);
    },
    async afterCapture() {
      if (process.env.KINGMAKER_RESOLVER_CLOSE_PROBE !== '1' || args[0] !== 'resolver-intake') return;
      const closed = new Promise(resolve => channel.once('close', resolve));
      channel.write('{"command":"exercise.close"}\n');
      const deadline = setTimeout(() => channel.destroy(), 5_000);
      try {
        await closed;
        await startup.then(transport => transport.stop());
        console.error(JSON.stringify({ event: 'mesh-channel-close-teardown-complete' }));
      } finally { clearTimeout(deadline); }
    },
    async startBoundWindow({ window, credential, source, record }) {
      if (!activeTransport?.credential || credential?.secret !== activeTransport.credential ||
          window !== activeTransport.receiver.binding.window) {
        throw Error('MEDIA_RESOLVER_ADAPTER_SESSION_INVALID');
      }
      const { startResolverBoundWindow } = await import('./resolver-window-session.mjs');
      return startResolverBoundWindow({
        root, state: activeTransport.stateDir, bindingStore: activeTransport.receiver.binding.stateDir, binding: window, credential, source,
        verifyWrongVideo: args[0] === 'resolver-intake',
        record: entry => {
          if (entry.event === 'window-watch-metadata-read' || entry.event === 'window-watch-response-metadata' || entry.event === 'window-watch-player-state' ||
              entry.event === 'window-watch-playback-unproven' || entry.event === 'window-watch-mse-ledger' ||
              entry.event === 'proxy-watch-stream-timing' || entry.event === 'window-watch-caption-evidence' ||
              entry.event === 'window-watch-still' || entry.event === 'window-watch-still-unavailable') {
            return record?.(entry);
          }
          return resolverLauncher.record(entry);
        },
      });
    },
  };
}
try {
  const code = await main(args, { resolverLauncher, closeResolverSession });
  await closeResolverSession?.();
  if (typeof code === 'number') process.exit(code);
} catch (error) {
  await closeResolverSession?.();
  console.error(error);
  process.exit(1);
}
