// Shared hermetic fixtures for the WP6 owner-voice suites.
//
// Fakes live ONLY at the OS boundary: the OS keychain (safeStorage — a real AES-256-GCM sealer
// with a per-process random key, standing in for macOS Keychain), Electron's ipcMain, and the
// speaker model (synthetic, deterministic unit vectors with exactly controlled cosines).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DIM = 192; // CAM++ embedding width

function seeded(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0xffffffff - 0.5; };
}

export function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

export function cos(a: number[], b: number[]): number {
  let d = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na) * Math.sqrt(nb));
}

/** A deterministic unit voiceprint. Distinct seeds ⇒ near-orthogonal speakers. */
export function voiceprint(seed: number, dim = DIM): number[] {
  const r = seeded(seed);
  return normalize(Array.from({ length: dim }, () => r()));
}

/** A unit vector whose cosine to unit `base` is EXACTLY `c` (Gram-Schmidt on a seeded direction). */
export function withCosine(base: number[], c: number, seed: number): number[] {
  const b = normalize(base);
  const r = voiceprint(seed * 7919 + 17, b.length);
  const proj = r.reduce((a, x, i) => a + x * b[i], 0);
  const u = normalize(r.map((x, i) => x - proj * b[i]));
  const s = Math.sqrt(Math.max(0, 1 - c * c));
  return b.map((x, i) => c * x + s * u[i]);
}

/** Stand-in for Electron safeStorage (macOS Keychain-backed AES). Real AES-256-GCM, random key. */
export function makeFakeSafeStorage(available = true) {
  const key = randomBytes(32);
  let calls = { encrypt: 0, decrypt: 0 };
  return {
    calls,
    isEncryptionAvailable: () => available,
    encryptString(plain: string): Buffer {
      calls.encrypt += 1;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([Buffer.from('FAKESEAL1'), iv, c.getAuthTag(), ct]);
    },
    decryptString(buf: Buffer): string {
      calls.decrypt += 1;
      const b = Buffer.from(buf);
      if (b.subarray(0, 9).toString() !== 'FAKESEAL1') throw new Error('not sealed');
      const iv = b.subarray(9, 21); const tag = b.subarray(21, 37); const ct = b.subarray(37);
      const d = createDecipheriv('aes-256-gcm', key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    },
  };
}

/** A safeStorage that "encrypts" to plaintext — must be refused by the store. */
export function makePlaintextSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(plain, 'utf8'),
    decryptString: (buf: Buffer) => Buffer.from(buf).toString('utf8'),
  };
}

export interface FakeIpc {
  handlers: Map<string, (event: any, ...args: any[]) => any>;
  handle(channel: string, fn: (event: any, ...args: any[]) => any): void;
  removeHandler(channel: string): void;
  invoke(channel: string, event: any, ...args: any[]): Promise<any>;
}

/** Stand-in for Electron ipcMain.handle/removeHandler + renderer invoke. */
export function makeFakeIpcMain(): FakeIpc {
  const handlers = new Map<string, (event: any, ...args: any[]) => any>();
  return {
    handlers,
    handle(channel, fn) { if (handlers.has(channel)) throw new Error(`second handler for ${channel}`); handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
    async invoke(channel, event, ...args) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`no handler for ${channel}`);
      return fn(event, ...args);
    },
  };
}

/** A fake webContents sender. `authoritative` is what the injected isAuthoritativeSender() reads. */
export function makeSender(authoritative: boolean) {
  const sent: Array<{ channel: string; payload: any }> = [];
  return {
    sent,
    event: { sender: { id: authoritative ? 1 : 2, authoritative, isDestroyed: () => false, send: (channel: string, payload: any) => { sent.push({ channel, payload: JSON.parse(JSON.stringify(payload)) }); } } },
  };
}

export const isAuthoritativeSender = (event: any) => event?.sender?.authoritative === true;

export function tempUserData(tag: string): string {
  return mkdtempSync(join(tmpdir(), `solomon-wp6-${tag}-`));
}

export const TEST_KEY_HEX = 'a5'.repeat(32);

/**
 * Enroll `base` as the owner through the REAL guarded IPC + enrollment path: enroll-start, five
 * coherent PTT samples reading the prompts, enroll-commit.
 */
export async function enrollOwnerViaIpc(ownerVoice: any, ipc: FakeIpc, base: number[], seed = 100) {
  const { event } = makeSender(true);
  const started = await ipc.invoke('solomon:owner-voice:enroll-start', event);
  if (!started.ok) throw new Error(`enroll-start refused: ${started.reason}`);
  for (let i = 0; i < 5; i += 1) {
    const prompt = ownerVoice.enrollment.progress().currentPrompt;
    const r = ownerVoice.enrollment.addSample({ embedding: withCosine(base, 0.95, seed + i), speechMs: 2200, capturedDuringNarration: false, transcript: prompt });
    if (!r.accepted) throw new Error(`sample ${i} rejected: ${r.reason}`);
  }
  const committed = await ipc.invoke('solomon:owner-voice:enroll-commit', event);
  if (!committed.ok) throw new Error(`enroll-commit refused: ${committed.reason}`);
  return committed;
}

export function makeChecker(suite: string) {
  let passed = 0; const failures: string[] = [];
  return {
    check(name: string, cond: boolean, detail = '') {
      if (cond) { passed += 1; console.log(`  PASS ${name}`); }
      else { failures.push(name); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
    },
    done() {
      const total = passed + failures.length;
      console.log(`\n${suite} ${passed}/${total}${failures.length ? ` — FAILED: ${failures.join(', ')}` : ''}`);
      process.exit(failures.length ? 1 : 0);
    },
  };
}
