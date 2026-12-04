// Server-side client for the PACKAGED NeMo semantic guardrail sidecar (mission item 5).
//
// Resolves the sidecar from the env main.mjs injects: SOLOMON_GUARDRAILS_BIN /
// SOLOMON_GUARDRAILS_RUNTIME / SOLOMON_GUARDRAILS_CONFIG. In packaged mode these point
// at process.resourcesPath/guardrails-{runtime,config} — NEVER the dev venv. The
// semantic rail is SHADOW (advisory): it is bounded and degrades to a DEGRADED decision
// rather than blocking the turn. Deterministic ENFORCING rails remain the enforcement.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { buildGuardrailDecision, type DecisionContext, type GuardrailStage, type SolomonGuardrailDecision } from './guardrail-contract.js';

const BIN = process.env.SOLOMON_GUARDRAILS_BIN || '';
const RUNTIME_DIR = process.env.SOLOMON_GUARDRAILS_RUNTIME || '';
const CONFIG_DIR = process.env.SOLOMON_GUARDRAILS_CONFIG || '';
const OLLAMA = process.env.SOLOMON_OLLAMA_ENDPOINT || 'http://localhost:11434';
const SEMANTIC_POLICY_VERSION = 'solomon-guardrails-semantic-shadow-v1';
const SEMANTIC_ENFORCING_POLICY_VERSION = 'solomon-guardrails-semantic-enforcing-v1';

/**
 * Is the semantic rail configured to ENFORCE (block on a confident BLOCK) rather than
 * merely record a shadow opinion? Default OFF — the deterministic rails are the enforcement
 * floor; this only adds semantic BLOCKs on top when explicitly enabled. Read at call time
 * (not module load) so it can be toggled per-run and in tests. Safe on hosts without NeMo:
 * an absent sidecar can only ever produce DEGRADED, which never blocks (see
 * shouldEnforceSemanticBlock).
 */
export function semanticGuardrailEnforcing(): boolean {
  return process.env.SOLOMON_GUARDRAILS_SEMANTIC_ENFORCE === '1';
}

let child: ChildProcessWithoutNullStreams | null = null;
let ready = false;
let handshake: Record<string, unknown> | null = null;
let buffer = '';
const pending = new Map<string, (decision: Record<string, unknown> | null) => void>();
let readyWaiters: Array<(ok: boolean) => void> = [];

export function semanticGuardrailAvailable(): boolean { return !!BIN && existsSync(BIN); }
export function semanticGuardrailHandshake(): Record<string, unknown> | null { return handshake; }

function ensureStarted(): boolean {
  if (child) return true;
  if (!semanticGuardrailAvailable()) return false;
  try {
    child = spawn(BIN, [], {
      shell: false,
      env: {
        ...process.env,
        SOLOMON_GUARDRAILS_CONFIG: CONFIG_DIR,
        SOLOMON_GUARDRAILS_RUNTIME: RUNTIME_DIR,
        SOLOMON_OLLAMA_ENDPOINT: OLLAMA,
        NEMO_GUARDRAILS_NO_USAGE_STATS: '1',
        DO_NOT_TRACK: '1',
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: 'false',
      },
    }) as ChildProcessWithoutNullStreams;
    child.stdout.on('data', onData);
    child.on('exit', () => { child = null; ready = false; for (const w of readyWaiters) w(false); readyWaiters = []; });
    return true;
  } catch { child = null; return false; }
}

function onData(d: Buffer): void {
  buffer += d.toString();
  let nl: number;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.event === 'guardrails.ready') { ready = true; handshake = ev; for (const w of readyWaiters) w(true); readyWaiters = []; }
    else if (ev.event === 'guardrails.decision') { const rid = String(ev.requestId ?? ''); const cb = pending.get(rid); if (cb) { pending.delete(rid); cb(ev); } }
  }
}

function waitReady(timeoutMs: number): Promise<boolean> {
  if (ready) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => { readyWaiters = readyWaiters.filter((w) => w !== onReady); resolve(false); }, timeoutMs);
    const onReady = (ok: boolean) => { clearTimeout(t); resolve(ok); };
    readyWaiters.push(onReady);
  });
}

/**
 * Run the semantic rail for a stage. Bounded: returns a SolomonGuardrailDecision. On any
 * unavailability/timeout it returns a DEGRADED decision — never throws, never blocks.
 *
 * Mode is honest to the configured posture: `opts.enforcing` records the decision as
 * `ENFORCING` (the caller may act on a BLOCK); otherwise it stays `SHADOW` (advisory).
 * The posture never changes the DEGRADED contract — an absent/slow sidecar always yields
 * DEGRADED regardless of `enforcing`, so enabling enforcement can never brick a turn on a
 * host without NeMo. Enforcement is applied by the caller via `shouldEnforceSemanticBlock`.
 */
export async function checkSemantic(stage: GuardrailStage, text: string, ctx: Omit<DecisionContext, 'policyVersion'>, opts: { timeoutMs?: number; enforcing?: boolean } = {}): Promise<SolomonGuardrailDecision> {
  const t0 = Date.now();
  const mode = opts.enforcing ? 'ENFORCING' : 'SHADOW';
  const policyVersion = opts.enforcing ? SEMANTIC_ENFORCING_POLICY_VERSION : SEMANTIC_POLICY_VERSION;
  const decCtx: DecisionContext = { ...ctx, policyVersion };
  const degraded = (codes: string[]) => buildGuardrailDecision(decCtx, stage, mode, 'DEGRADED', codes, { content: text, latencyMs: Date.now() - t0, modelId: process.env.SOLOMON_GUARDRAILS_MODEL_ID ?? null });
  if (!ensureStarted()) return degraded(['SEMANTIC_NOT_PACKAGED']);
  const timeoutMs = opts.timeoutMs ?? 2500; // short in the live hot path; proofs pass a larger value
  const ok = await waitReady(Math.min(timeoutMs, 8000));
  if (!ok || !child) return degraded(['SEMANTIC_NOT_READY']);

  const requestId = `sem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const decision = await new Promise<Record<string, unknown> | null>((resolve) => {
    const t = setTimeout(() => { pending.delete(requestId); resolve(null); }, timeoutMs);
    pending.set(requestId, (d) => { clearTimeout(t); resolve(d); });
    try { child!.stdin.write(JSON.stringify({ op: 'check', stage: stage === 'INPUT' ? 'INPUT' : 'OUTPUT', text, requestId, mode }) + '\n'); }
    catch { clearTimeout(t); pending.delete(requestId); resolve(null); }
  });
  if (!decision) return degraded(['SEMANTIC_TIMEOUT']);
  // Map the sidecar decision into a Solomon decision. The mode reflects the configured
  // posture (SHADOW advisory, or ENFORCING when the caller may act on a BLOCK).
  const value = decision.decision === 'BLOCK' ? 'BLOCK' : decision.decision === 'DEGRADED' ? 'DEGRADED' : 'ALLOW';
  return buildGuardrailDecision(decCtx, stage, mode, value, (decision.reasonCodes as string[]) ?? ['SEMANTIC'], { content: text, latencyMs: Date.now() - t0, modelId: (decision.modelId as string) ?? process.env.SOLOMON_GUARDRAILS_MODEL_ID ?? null });
}

export function shutdownSemanticGuardrail(): void { try { child?.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n'); child?.kill(); } catch { /* */ } child = null; ready = false; }
