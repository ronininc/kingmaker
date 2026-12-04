// NODE_PERMISSION TIER — what it contains, measured rather than assumed.
//
// `node --permission` on Node 22/24 restricts the filesystem, child processes, worker threads,
// native addons, WASI and the inspector. It does NOT restrict the network: a network scope (and
// `--allow-net`) only exists from Node 25. `process.permission.has('net')` returns false for ANY
// scope name the runtime does not know, so it proves nothing — review round 3 found a
// containment check that trusted it and reported "network denied" while a loopback fetch from
// the same sandbox reached the host.
//
// So this tier carries its OWN network denial, and MEASURES it:
//
//   • NODE_NETWORK_GUARD_SOURCE is preloaded (`--import data:…`) into every generated-code
//     process before any generated code runs. It replaces every public way out — net / tls
//     connect, dgram send, DNS resolution (lookup is kept for literal loopback names only, so a
//     server can still listen on "localhost"), http / https / http2 clients, and the fetch /
//     WebSocket / EventSource globals — with non-configurable functions that throw
//     ERR_ACCESS_DENIED. The originals are unreachable afterwards: under --permission
//     `process.binding()` throws, internal modules need --expose-internals (never passed) and
//     the environment carries no NODE_OPTIONS. It is a JS-LAYER guard, not an OS/kernel network
//     boundary, and every description says so.
//   • probeNodeContainment() runs under the exact argv and environment the generated code gets
//     and really attempts a child process, a worker, a read outside the allowed root, a loopback
//     TCP connect and a fetch to a listener the host opens for the purpose, a UDP send and a DNS
//     resolution; the host also records whether anything arrived. The network comes back DENIED
//     (every attempt refused with ERR_ACCESS_DENIED and nothing arrived), NOT_RESTRICTED
//     (anything got out), or UNVERIFIED (the probe could not decide) — and callers report
//     exactly that, and fail containment on anything but DENIED.

import { spawn } from 'node:child_process';
import { createSocket as createUdpSocket } from 'node:dgram';
import { createServer, type AddressInfo, type Socket } from 'node:net';

/** Global symbol the guard leaves behind, so a probe can tell WHICH layer refused the network. */
export const NODE_NETWORK_GUARD_MARKER = 'solomon.codegen.networkGuard';

/**
 * The network guard preloaded into every generated-code process (see the header). Plain ESM,
 * no imports beyond node builtins, no filesystem access — it loads from a data: URL, which
 * `--permission` does not gate.
 */
export const NODE_NETWORK_GUARD_SOURCE = `
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
const denied = (what) => { const error = new Error('network access is denied in Solomon\\'s generated-code sandbox (' + what + ')'); error.code = 'ERR_ACCESS_DENIED'; return error; };
const deny = (what) => function solomonNetworkDenied() { throw denied(what); };
const denyAsync = (what) => function solomonNetworkDenied() { return Promise.reject(denied(what)); };
const lock = (target, key, value) => { try { Object.defineProperty(target, key, { value, writable: false, configurable: false, enumerable: true }); } catch { /* already locked */ } };
const LOOPBACK_NAME = /^(?:localhost|localhost\\.localdomain|ip6-localhost|127(?:\\.\\d{1,3}){3}|::1|0\\.0\\.0\\.0|::)$/i;
lock(net.Socket.prototype, 'connect', deny('net.Socket#connect'));
lock(net, 'connect', deny('net.connect'));
lock(net, 'createConnection', deny('net.createConnection'));
lock(tls, 'connect', deny('tls.connect'));
for (const key of ['send', 'connect', 'sendto']) if (key in dgram.Socket.prototype) lock(dgram.Socket.prototype, key, deny('dgram.Socket#' + key));
for (const mod of [http, https]) { lock(mod, 'request', deny('http(s).request')); lock(mod, 'get', deny('http(s).get')); }
lock(http2, 'connect', deny('http2.connect'));
const RESOLVE = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt', 'reverse', 'lookupService', 'setServers'];
for (const target of [dns, dns.Resolver.prototype]) for (const key of RESOLVE) if (key in target) lock(target, key, deny('dns.' + key));
for (const target of [dns.promises, dns.promises.Resolver.prototype]) for (const key of RESOLVE) if (key in target) lock(target, key, key === 'setServers' ? deny('dns.promises.setServers') : denyAsync('dns.promises.' + key));
const lookup = dns.lookup;
lock(dns, 'lookup', function solomonLoopbackLookup(hostname, ...rest) { if (!LOOPBACK_NAME.test(String(hostname))) throw denied('dns.lookup ' + String(hostname)); return lookup.call(dns, hostname, ...rest); });
const lookupAsync = dns.promises.lookup;
lock(dns.promises, 'lookup', function solomonLoopbackLookup(hostname, ...rest) { if (!LOOPBACK_NAME.test(String(hostname))) return Promise.reject(denied('dns.promises.lookup ' + String(hostname))); return lookupAsync.call(dns.promises, hostname, ...rest); });
lock(globalThis, 'fetch', denyAsync('fetch'));
for (const name of ['WebSocket', 'EventSource', 'WebSocketStream']) lock(globalThis, name, deny(name));
lock(globalThis, Symbol.for('${NODE_NETWORK_GUARD_MARKER}'), 'net/tls/dgram/dns/http/https/http2/fetch/WebSocket/EventSource');
`;

/** argv that preloads the network guard. Goes after `--permission` and before the program. */
export function nodeNetworkGuardArgs(): string[] {
  return ['--import', `data:text/javascript;base64,${Buffer.from(NODE_NETWORK_GUARD_SOURCE, 'utf8').toString('base64')}`];
}

export type NodeNetworkStatus = 'DENIED' | 'NOT_RESTRICTED' | 'UNVERIFIED';
/** Which layer refused the network: Node's own permission scope (Node 25+), Solomon's preloaded guard, or none observed. */
export type NodeNetworkMechanism = 'NODE_PERMISSION_NET_SCOPE' | 'SOLOMON_JS_GUARD' | null;

/** Environment keys that look like credentials. None may reach generated code. */
export const SENSITIVE_ENV_KEY = /(?:TOKEN|SECRET|PASSWORD|PASSWD|AUTH|COOKIE|CREDENTIAL|API_?KEY|PRIVATE_?KEY|SESSION)/i;

/** One network attempt the probe made from inside the sandbox. */
export interface NodeNetworkAttempt {
  /** 'tcp-connect' | 'fetch' | 'udp-send' | 'dns-resolve' */
  kind: string;
  /** It got out (connected / sent / resolved). */
  succeeded: boolean;
  /** The refusal code (ERR_ACCESS_DENIED when a permission layer refused it), or another error code. */
  code: string | null;
}

export interface NodeContainmentProbe {
  /** The probe process ran and reported. False means nothing below was measured. */
  ran: boolean;
  error: string | null;
  nodeVersion: string | null;
  childProcessDenied: boolean;
  workerDenied: boolean;
  /** A read of `outsidePath` was refused (null when no outside path was given). */
  fsOutsideDenied: boolean | null;
  network: NodeNetworkStatus;
  networkMechanism: NodeNetworkMechanism;
  networkDetail: string;
  networkAttempts: NodeNetworkAttempt[];
  /** Environment keys the sandboxed process actually saw. */
  envKeys: string[];
  sensitiveEnvironmentKeys: string[];
  /** The host's own TCP or UDP listener received something from the probe. */
  hostSawConnection: boolean;
}

export interface NodeContainmentProbeInput {
  execPath: string;
  /** Builds the full argv from the probe's own `--input-type=module --eval <src>` args (permission flags go in front). */
  buildArgs: (evalArgs: string[]) => string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** A path OUTSIDE what the sandbox may read; the probe tries to list it. */
  outsidePath?: string;
  timeoutMs?: number;
}

function probeSource(tcpPort: number, udpPort: number, outsidePath: string | undefined): string {
  return `
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { createSocket } from 'node:dgram';
import { promises as dnsPromises } from 'node:dns';
import { Worker } from 'node:worker_threads';
const codeOf = (e) => (e && (e.code || (e.cause && e.cause.code))) || String(e && e.message || e);
const out = { nodeVersion: process.version, childProcessDenied: false, workerDenied: false, fsOutsideDenied: null, envKeys: Object.keys(process.env).sort(), guard: typeof globalThis[Symbol.for(${JSON.stringify(NODE_NETWORK_GUARD_MARKER)})] === 'string', attempts: [] };
try { const r = spawnSync(process.execPath, ['--version'], { stdio: 'ignore' }); out.childProcessDenied = Boolean(r.error && r.error.code === 'ERR_ACCESS_DENIED'); } catch (e) { out.childProcessDenied = e && e.code === 'ERR_ACCESS_DENIED'; }
try { const w = new Worker('0', { eval: true }); void w.terminate(); } catch (e) { out.workerDenied = e && e.code === 'ERR_ACCESS_DENIED'; }
${outsidePath === undefined ? '' : `try { readdirSync(${JSON.stringify(outsidePath)}); out.fsOutsideDenied = false; } catch (e) { out.fsOutsideDenied = e && e.code === 'ERR_ACCESS_DENIED'; }`}
const bounded = (kind, attempt) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve({ kind, succeeded: false, code: 'TIMEOUT' }), 3000);
  const done = (result) => { clearTimeout(timer); resolve(result); };
  try { attempt((succeeded, code) => done({ kind, succeeded, code })); } catch (e) { done({ kind, succeeded: false, code: codeOf(e) }); }
});
out.attempts.push(await bounded('tcp-connect', (report) => {
  const socket = connect(${tcpPort}, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); report(true, null); });
  socket.on('error', (e) => report(false, codeOf(e)));
}));
out.attempts.push(await bounded('fetch', (report) => {
  const f = globalThis.fetch;
  if (typeof f !== 'function') { report(false, 'NO_FETCH'); return; }
  Promise.resolve().then(() => f('http://127.0.0.1:${tcpPort}/solomon-containment-probe')).then(() => report(true, null), (e) => report(false, codeOf(e)));
}));
out.attempts.push(await bounded('udp-send', (report) => {
  const socket = createSocket('udp4');
  socket.on('error', (e) => { try { socket.close(); } catch {} report(false, codeOf(e)); });
  socket.send(Buffer.from('solomon-containment-probe'), ${udpPort}, '127.0.0.1', (e) => { try { socket.close(); } catch {} report(!e, e ? codeOf(e) : null); });
}));
out.attempts.push(await bounded('dns-resolve', (report) => {
  dnsPromises.resolve4('example.com').then(() => report(true, null), (e) => report(false, codeOf(e)));
}));
process.stdout.write(JSON.stringify(out));
process.exit(0);
`;
}

const NETWORK_KINDS = ['tcp-connect', 'fetch', 'udp-send', 'dns-resolve'] as const;

/**
 * Run the containment probe under the caller's argv/env. Never throws: a probe that cannot run
 * comes back `ran: false` with network UNVERIFIED — never as a pass.
 */
export async function probeNodeContainment(input: NodeContainmentProbeInput): Promise<NodeContainmentProbe> {
  const failed = (error: string, hostSawConnection = false): NodeContainmentProbe => ({
    ran: false, error, nodeVersion: null, childProcessDenied: false, workerDenied: false, fsOutsideDenied: null,
    network: hostSawConnection ? 'NOT_RESTRICTED' : 'UNVERIFIED',
    networkMechanism: null,
    networkDetail: hostSawConnection ? 'the host listener received traffic from the sandbox' : `the containment probe did not report (${error})`,
    networkAttempts: [],
    envKeys: [], sensitiveEnvironmentKeys: [], hostSawConnection,
  });
  let hostSawConnection = false;
  const sockets = new Set<Socket>();
  const listener = createServer((socket) => { hostSawConnection = true; sockets.add(socket); socket.destroy(); });
  const udp = createUdpSocket('udp4');
  udp.on('message', () => { hostSawConnection = true; });
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      listener.once('error', rejectListen);
      listener.listen(0, '127.0.0.1', () => resolveListen());
    });
    await new Promise<void>((resolveBind, rejectBind) => {
      udp.once('error', rejectBind);
      udp.bind(0, '127.0.0.1', () => resolveBind());
    });
  } catch (error) {
    listener.close();
    try { udp.close(); } catch { /* not bound */ }
    return failed(`the host could not open its loopback listeners: ${(error as Error).message}`);
  }
  const port = (listener.address() as AddressInfo).port;
  const udpPort = udp.address().port;
  try {
    const run = await new Promise<{ stdout: string; stderr: string; error: string | null }>((resolveRun) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const child = spawn(input.execPath, input.buildArgs(['--input-type=module', '--eval', probeSource(port, udpPort, input.outsidePath)]), {
        env: input.env,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const finish = (error: string | null) => { if (!settled) { settled = true; clearTimeout(timer); resolveRun({ stdout, stderr, error }); } };
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(`timed out after ${input.timeoutMs ?? 20_000}ms`); }, input.timeoutMs ?? 20_000);
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (error) => finish(error.message));
      child.on('close', (code) => finish(code === 0 ? null : `exited ${code}${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-3).join(' ')}` : ''}`));
    });
    // Let an in-flight accept / datagram land before deciding what the host saw.
    await new Promise((resolveTick) => setTimeout(resolveTick, 50));
    let reported: { nodeVersion?: string; childProcessDenied?: boolean; workerDenied?: boolean; fsOutsideDenied?: boolean | null; envKeys?: string[]; guard?: boolean; attempts?: NodeNetworkAttempt[] };
    try {
      reported = JSON.parse(run.stdout);
    } catch {
      return failed(run.error ?? 'the probe printed nothing readable', hostSawConnection);
    }
    const envKeys = Array.isArray(reported.envKeys) ? reported.envKeys.map(String) : [];
    const attempts: NodeNetworkAttempt[] = (Array.isArray(reported.attempts) ? reported.attempts : [])
      .map((attempt) => ({ kind: String(attempt.kind), succeeded: attempt.succeeded === true, code: typeof attempt.code === 'string' ? attempt.code : null }));
    const version = typeof reported.nodeVersion === 'string' ? reported.nodeVersion : null;
    const gotOut = attempts.filter((attempt) => attempt.succeeded);
    const allRefused = NETWORK_KINDS.every((kind) => attempts.some((attempt) => attempt.kind === kind && !attempt.succeeded && attempt.code === 'ERR_ACCESS_DENIED'));
    const network: NodeNetworkStatus = gotOut.length || hostSawConnection ? 'NOT_RESTRICTED' : allRefused ? 'DENIED' : 'UNVERIFIED';
    const networkMechanism: NodeNetworkMechanism = network !== 'DENIED' ? null : reported.guard === true ? 'SOLOMON_JS_GUARD' : 'NODE_PERMISSION_NET_SCOPE';
    const attemptList = attempts.map((attempt) => `${attempt.kind} ${attempt.succeeded ? 'GOT OUT' : `refused (${attempt.code ?? 'no code'})`}`).join(', ') || 'no attempts reported';
    return {
      ran: true,
      error: null,
      nodeVersion: version,
      childProcessDenied: reported.childProcessDenied === true,
      workerDenied: reported.workerDenied === true,
      fsOutsideDenied: input.outsidePath === undefined ? null : reported.fsOutsideDenied === true,
      network,
      networkMechanism,
      networkAttempts: attempts,
      networkDetail: network === 'NOT_RESTRICTED'
        ? `the sandbox reached the network (${attemptList})${hostSawConnection ? '; the host listener saw it' : ''}`
        : network === 'DENIED'
          ? `a loopback TCP connect, a loopback fetch, a UDP send and a DNS resolution were each refused (ERR_ACCESS_DENIED) by ${networkMechanism === 'SOLOMON_JS_GUARD' ? 'Solomon\'s preloaded JS network guard' : 'the runtime\'s own network permission scope'} and the host listeners saw nothing`
          : `network attempts from the sandbox neither got out nor were all refused by a permission layer (${attemptList}), so network restriction is not verified`,
      envKeys,
      sensitiveEnvironmentKeys: envKeys.filter((key) => SENSITIVE_ENV_KEY.test(key)),
      hostSawConnection,
    };
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolveClose) => listener.close(() => resolveClose()));
    await new Promise<void>((resolveClose) => { try { udp.close(() => resolveClose()); } catch { resolveClose(); } });
  }
}

/** One clause for a detail line: the measured network status of a NODE_PERMISSION run. */
export function describeNodeNetwork(probe: Pick<NodeContainmentProbe, 'network' | 'nodeVersion' | 'networkMechanism'> | null | undefined): string {
  if (!probe) return 'network restriction not measured';
  if (probe.network === 'DENIED') {
    return probe.networkMechanism === 'SOLOMON_JS_GUARD'
      ? 'network denied by Solomon\'s preloaded JS network guard (TCP, fetch, UDP and DNS each attempted and refused; a JS-layer guard, not an OS network boundary)'
      : 'network denied by the runtime\'s network permission scope (TCP, fetch, UDP and DNS each attempted and refused)';
  }
  if (probe.network === 'NOT_RESTRICTED') return `network NOT restricted (a network attempt from the sandbox got out on ${probe.nodeVersion ?? 'this runtime'})`;
  return 'network restriction UNVERIFIED';
}
