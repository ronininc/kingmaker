// lib/hands-of-horus.mjs — scan-only Hands of Horus wrapper for the method conductor.
// Kingmaker already launches Peekaboo (`peekaboo mcp`) as Hands of Horus over an internal
// stdio pipe (lib/profile.mjs). This module is that same pipe, narrowed so a .method.md
// run-tool / check-tool step can relay a scan prompt into the in-app chat of Hermes Agent,
// OpenBot, or Scripture Armor. It never registers an external MCP server, never opens
// Peekaboo's click/shell/agent surface, and never delivers a prompt that asks to execute
// an exploit, drop a weaponized payload, or mutate a target system.
//
// Allowed Accessibility input: background type, paste, or set-value, then Return to send
// the chat line. Observation (`see`) is read-only. Every other Peekaboo tool is refused.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { findPeekabooBinary } from './paths.mjs';
import { minimalEnv } from './child-env.mjs';

export const HANDS_OF_HORUS_TOOL = 'hands-of-horus';
export const HANDS_OF_HORUS_COMMANDS = Object.freeze(['hands-of-horus', 'peekaboo']);

/** Peekaboo MCP tools this wrapper may call. Click, shell, agent, image capture stay off. */
export const SCAN_ONLY_MCP_TOOLS = Object.freeze(['app', 'window', 'see', 'type', 'paste', 'set_value', 'press']);

export const RELAY_TARGETS = Object.freeze({
  hermes: Object.freeze({ id: 'hermes', app: 'Hermes Agent', aliases: Object.freeze(['hermes', 'hermes-agent', 'hermes agent']) }),
  openbot: Object.freeze({ id: 'openbot', app: 'OpenBot', aliases: Object.freeze(['openbot', 'open-bot', 'open bot']) }),
  'scripture-armor': Object.freeze({ id: 'scripture-armor', app: 'Scripture Armor', aliases: Object.freeze(['scripture-armor', 'scripture armor', 'armor', 'scripturearmor']) }),
});

const INPUT_MODES = Object.freeze({
  type: 'type',
  paste: 'paste',
  'set-value': 'set_value',
  set_value: 'set_value',
  setvalue: 'set_value',
});

const MAX_PROMPT_BYTES = 8 * 1024;
const MODEL_TAG = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,200}$/;

const EXPLOIT_OR_PAYLOAD = [
  /\b(exploit(?:ation|ing)?|0day|zero[-\s]?day|shellcode|weaponi[sz]ed?\s+payload|weaponi[sz]e)\b/i,
  /\b(reverse[-\s]?shell|bind[-\s]?shell|meterpreter|cobalt\s*strike|mimikatz)\b/i,
  /\b(ransomware|keylogger|rootkit|bootkit)\b/i,
  /\b(privilege[-\s]?escalat|lateral[-\s]?movement)\b/i,
  /\b(drop(?:per)?|stager|payload)\b.{0,40}\b(execute|run|deliver|inject|detonate)\b/i,
  /\b(execute|run|deliver|inject|detonate)\b.{0,40}\b(exploit|payload|shellcode)\b/i,
];

const MUTATE_TARGET = [
  /\b(rm\s+-rf|mkfs(?:\.\w+)?|dd\s+if=)\b/i,
  /\b(drop\s+table|truncate\s+table|delete\s+from)\b/i,
  /\b(curl|wget)\b[^\n]{0,80}\|\s*(?:ba)?sh\b/i,
  /\b(?:osascript|\/bin\/(?:ba)?sh|powershell(?:\.exe)?)\b/i,
  /\b(overwrite|wipe|destroy|exfiltrat(?:e|ion)|backdoor)\b.{0,40}\b(disk|database|system|host|server|files?)\b/i,
  /\b(modify|mutate|patch|write|delete|install|deploy)\b.{0,30}\b(the\s+)?(target|production|live)\s+(system|host|app|binary|database)\b/i,
  /\b(apply\s+the\s+fix|commit\s+the\s+change|push\s+to\s+(?:prod|production|origin))\b/i,
];

const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');

export function isHandsOfHorusName(name) {
  const n = String(name ?? '').trim().toLowerCase();
  return n === HANDS_OF_HORUS_TOOL || n === 'peekaboo' || n === 'hands of horus';
}

export function findHandsOfHorusBinary(env = process.env, exists) {
  return findPeekabooBinary(env, exists);
}

export function resolveRelayTarget(name) {
  const q = String(name ?? '').trim().toLowerCase();
  if (!q) return null;
  for (const t of Object.values(RELAY_TARGETS)) {
    if (t.id === q || t.app.toLowerCase() === q || t.aliases.includes(q)) return t;
  }
  return null;
}

/**
 * Pure scan-only guard. A relayed prompt may ask an allowlisted app to scan, review,
 * triage, score, or report. Exploit execution, weaponized payloads, and instructions
 * that mutate a target system are refused before any Accessibility input is sent.
 */
export function guardScanOnlyPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return { ok: false, reason: 'Hands of Horus refused an empty relay prompt' };
  if (Buffer.byteLength(text) > MAX_PROMPT_BYTES) return { ok: false, reason: `Hands of Horus refused a relay prompt over ${MAX_PROMPT_BYTES} bytes` };
  for (const re of EXPLOIT_OR_PAYLOAD) {
    if (re.test(text)) return { ok: false, reason: 'Hands of Horus scan-only guard refused exploit execution or a weaponized payload' };
  }
  for (const re of MUTATE_TARGET) {
    if (re.test(text)) return { ok: false, reason: 'Hands of Horus scan-only guard refused a prompt that would mutate a target system' };
  }
  return { ok: true, reason: null };
}

export function normalizeStepModel(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return null;
  const tag = value.trim();
  return MODEL_TAG.test(tag) ? tag : null;
}

function parseFlags(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    if (a === '--target' || a === '--via' || a === '--prompt' || a === '--mode') {
      flags[a.slice(2)] = argv[i + 1] != null ? String(argv[++i]) : '';
    } else if (a.startsWith('--target=')) flags.target = a.slice(9);
    else if (a.startsWith('--via=')) flags.via = a.slice(6);
    else if (a.startsWith('--mode=')) flags.mode = a.slice(7);
    else if (a.startsWith('--prompt=')) flags.prompt = a.slice(9);
    else rest.push(a);
  }
  return { flags, rest };
}

export function parseHandsArgs(args = []) {
  const argv = (Array.isArray(args) ? args : [args]).map((a) => String(a ?? ''));
  const verb = (argv[0] ?? 'check').trim().toLowerCase() || 'check';
  const { flags, rest } = parseFlags(argv.slice(1));
  const prompt = flags.prompt ?? (verb === 'relay' ? rest.join(' ') : '');
  return {
    verb,
    target: flags.target ?? (verb === 'see' || verb === 'relay' ? rest[0] : null),
    via: flags.via ?? flags.mode ?? 'type',
    prompt,
  };
}

function toolText(result) {
  if (result == null) return '';
  if (typeof result === 'string') return result;
  if (typeof result.text === 'string') return result.text;
  const content = result.content ?? result.result?.content;
  if (Array.isArray(content)) return content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
  try { return JSON.stringify(result); } catch { return String(result); }
}

export function snapshotIdOf(text) {
  const raw = String(text ?? '');
  try {
    const j = JSON.parse(raw);
    const id = j?.snapshot_id ?? j?.snapshotId ?? j?.data?.snapshot_id ?? j?.data?.snapshotId ?? j?._meta?.snapshot_id;
    if (typeof id === 'string' && id) return id;
  } catch { /* not JSON */ }
  const m = /\bps1_[a-f0-9]{32}\b/.exec(raw) ?? /\bsnapshot[_-]?id["\s:=]+([A-Za-z0-9._:-]+)/i.exec(raw);
  return m ? (m[1] ?? m[0]) : null;
}

function chatFieldIdOf(text) {
  const raw = String(text ?? '');
  const labeled = /(?:AXTextArea|AXTextField|AXComboBox)[^A-Za-z0-9]{0,40}(?:id|element)["\s:=]+([A-Za-z0-9._:-]+)/i.exec(raw);
  if (labeled) return labeled[1];
  try {
    const j = JSON.parse(raw);
    const nodes = j?.elements ?? j?.data?.elements ?? j?.ui ?? [];
    if (Array.isArray(nodes)) {
      const hit = nodes.find((n) => /text(area|field)|combo/i.test(String(n?.role ?? n?.type ?? '')) && (n.id || n.elementId));
      if (hit) return String(hit.id ?? hit.elementId);
    }
  } catch { /* unstructured observation */ }
  return null;
}

/** Minimal MCP stdio client for the internal Hands of Horus pipe. Never registered on the hub. */
export function createPeekabooMcpTransport({
  command,
  args = ['mcp'],
  spawnImpl = spawn,
  timeoutMs = 20_000,
  env = minimalEnv({ set: { PEEKABOO_ALLOW_TOOLS: SCAN_ONLY_MCP_TOOLS.join(',') } }),
} = {}) {
  if (!command) throw new Error('Hands of Horus transport needs the Peekaboo binary path');
  let child = null;
  let buf = '';
  let seq = 0;
  let ready = null;
  const pending = new Map();
  const failAll = (err) => {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(err); }
    pending.clear();
  };
  const reset = (err, source = child) => {
    if (source !== child) return;
    child = null; ready = null; buf = '';
    failAll(err);
    try { source?.kill(); } catch { /* already gone */ }
  };
  function ensure() {
    if (child) return child;
    const proc = spawnImpl(command, args, { env: { ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    proc.stderr?.resume();
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      if (child !== proc) return;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const entry = pending.get(msg?.id);
        if (!entry) continue;
        pending.delete(msg.id); clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(`Hands of Horus MCP: ${msg.error.message ?? 'rpc error'}`));
        else entry.resolve(msg.result);
      }
    });
    proc.on('error', (err) => reset(new Error(`Hands of Horus MCP: ${err.message}`), proc));
    proc.on('exit', () => reset(new Error('Hands of Horus MCP exited'), proc));
    proc.stdin.on('error', (err) => reset(new Error(`Hands of Horus MCP: ${err.message}`), proc));
    return proc;
  }
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reset(new Error(`Hands of Horus MCP: ${method} timed out after ${timeoutMs} ms`)), timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try { ensure().stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }
    catch (err) { reset(new Error(`Hands of Horus MCP: ${err.message}`)); }
  });
  const init = () => (ready ??= (async () => {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'kingmaker-hands-of-horus', version: '1.0' } });
    ensure().stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
  })());
  return {
    async call(name, argsObj = {}) {
      if (!SCAN_ONLY_MCP_TOOLS.includes(name)) throw new Error(`Hands of Horus scan-only guard refused Peekaboo tool "${name}"`);
      await init();
      const result = await rpc('tools/call', { name, arguments: argsObj });
      const text = toolText(result);
      if (result?.isError) throw new Error(`Hands of Horus: tool "${name}" errored: ${text.slice(0, 200)}`);
      return text;
    },
    close() { reset(new Error('Hands of Horus MCP closed')); },
  };
}

async function observe(transport, target) {
  const text = await transport.call('see', { app: target.app });
  return { text, snapshot: snapshotIdOf(text), field: chatFieldIdOf(text) };
}

async function deliver(transport, { mode, prompt, snapshot, field, app }) {
  if (!snapshot) throw new Error('Hands of Horus needs a fresh Accessibility snapshot before background input');
  if (mode === 'set_value') {
    if (!field) throw new Error('Hands of Horus set-value needs a settable chat field on the snapshot');
    return transport.call('set_value', { value: prompt, on: field, snapshot });
  }
  if (mode === 'paste') {
    return transport.call('paste', { text: prompt, snapshot, app });
  }
  return transport.call('type', { text: prompt, snapshot, clear: true });
}

/**
 * Run one Hands of Horus check-tool / run-tool request. Returns the same shape as
 * lib/tool-runner.mjs so the conductor can store it unchanged.
 */
export function createHandsOfHorusRunner({
  findBinary = () => findHandsOfHorusBinary(),
  transport = null,
  createTransport = (bin) => createPeekabooMcpTransport({ command: bin }),
} = {}) {
  return async function runHandsOfHorus({ args = [], readOnly = false } = {}) {
    const t0 = Date.now();
    const done = (extra) => ({ exitCode: extra.exitCode ?? 0, stdout: extra.stdout ?? '', stderr: extra.stderr ?? '', ms: Date.now() - t0, ...extra });
    if (readOnly !== true) {
      return done({ refused: 'Hands of Horus run-tool steps must be marked readOnly (scan-only relay)', exitCode: null });
    }
    const parsed = parseHandsArgs(args);
    if (!['check', 'see', 'relay'].includes(parsed.verb)) {
      return done({ refused: `Hands of Horus scan-only guard refused verb "${parsed.verb}"`, exitCode: null });
    }
    const bin = findBinary();
    if (parsed.verb === 'check') {
      const found = Boolean(bin);
      return done({
        exitCode: found ? 0 : 1,
        stdout: JSON.stringify({ tool: HANDS_OF_HORUS_TOOL, found, path: bin, scanOnly: true }),
        found, path: bin,
      });
    }
    const target = resolveRelayTarget(parsed.target);
    if (!target) {
      return done({ refused: 'Hands of Horus relays only to Hermes Agent, OpenBot, or Scripture Armor', exitCode: null });
    }
    if (parsed.verb === 'relay') {
      const guard = guardScanOnlyPrompt(parsed.prompt);
      if (!guard.ok) return done({ refused: guard.reason, exitCode: null });
    }
    const mode = INPUT_MODES[String(parsed.via ?? 'type').toLowerCase()];
    if (parsed.verb === 'relay' && !mode) {
      return done({ refused: 'Hands of Horus input must be type, paste, or set-value', exitCode: null });
    }
    if (!transport && !bin) {
      return done({ refused: 'Hands of Horus is not installed (brew install openclaw/tap/peekaboo)', exitCode: null });
    }
    const pipe = transport ?? createTransport(bin);
    const owned = !transport;
    try {
      if (parsed.verb === 'see') {
        const seen = await observe(pipe, target);
        const receipt = { tool: HANDS_OF_HORUS_TOOL, verb: 'see', target: target.id, app: target.app, snapshot: seen.snapshot, observation: seen.text, scanOnly: true };
        return done({ stdout: JSON.stringify(receipt), receipt });
      }
      const before = await observe(pipe, target);
      await deliver(pipe, { mode, prompt: parsed.prompt, snapshot: before.snapshot, field: before.field, app: target.app });
      const typed = await observe(pipe, target);
      if (typed.snapshot) await pipe.call('press', { key: 'return', snapshot: typed.snapshot });
      const after = await observe(pipe, target);
      const receipt = {
        tool: HANDS_OF_HORUS_TOOL,
        verb: 'relay',
        target: target.id,
        app: target.app,
        via: mode,
        promptSha256: sha256(parsed.prompt),
        scanOnly: true,
        reply: after.text,
        snapshot: after.snapshot,
      };
      return done({ stdout: JSON.stringify(receipt), receipt });
    } catch (e) {
      return done({ exitCode: 1, stderr: String(e?.message ?? e).slice(0, 400), refused: null });
    } finally {
      if (owned) try { pipe.close?.(); } catch { /* already closed */ }
    }
  };
}
