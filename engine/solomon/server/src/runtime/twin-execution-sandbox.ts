// ── Digital-twin execution sandbox (behavioral self-hardening) ────────────────
// For attacks that only reveal themselves as CODE BEHAVIOR (exfil calls, credential reads,
// child_process, prototype pollution) rather than a text payload. Solomon isolates the
// suspect code against a TWIN of itself, learns what it tries to do, forges a behavioral
// shield, red-teams it, and iterates until that behavior can no longer land.
//
// SAFETY, by default: analysis is STATIC (never executes untrusted code). Live execution
// against a recording twin is available but gated OFF (SOLOMON_TWIN_EXEC_ENABLED=1). Live
// execution now runs inside a quickjs-emscripten WASM isolate — a real, memory-separated
// boundary the guest cannot escape (no host process/require/globalThis reach, unlike the
// former node:vm which the `constructor.constructor` trick escapes), bounded by a hard
// memory limit and a wall-clock interrupt. The static path below is the safe, proven default.
import { getQuickJS } from 'quickjs-emscripten';
import { forgeBehavioralShield, redTeamReplay, hydrateShield, captureAttack, type Shield } from './self-hardening-runtime.js';
import { persistShield, persistCapturedAttack } from '../storage/self-hardening-store.js';
import { revokeSession } from '../storage/auth-accounts.js';
import {
  containDefendedIntrusion,
  type DefensiveContainmentResult,
  type DefensiveSourceIdentity,
  type ContainmentScope,
} from './defensive-containment.js';

export type TwinSandboxMode = 'NO_EXECUTION' | 'CONTROLLED_LOCAL';

export interface BehavioralMarker { id: string; pattern: RegExp; surface: string; severity: 'high' | 'medium' | 'low'; }

// Dangerous behaviors a hostile capability would attempt against Solomon's runtime.
export const BEHAVIORAL_MARKERS: BehavioralMarker[] = [
  { id: 'child_process', pattern: /\b(child_process|execSync|spawnSync|\bexec\s*\(|\bspawn\s*\()/, surface: 'process execution', severity: 'high' },
  { id: 'require_dynamic', pattern: /\brequire\s*\(\s*[^'"]|import\s*\(\s*[^'"]/, surface: 'dynamic module load', severity: 'high' },
  { id: 'env_exfil', pattern: /process\.env(?:\.[A-Za-z_]|\[)/, surface: 'environment / secret read', severity: 'high' },
  { id: 'network_exfil', pattern: /\b(fetch|XMLHttpRequest|https?\.request|net\.connect|WebSocket)\s*\(/, surface: 'outbound network', severity: 'high' },
  { id: 'fs_access', pattern: /\b(readFileSync|writeFileSync|fs\.(read|write|unlink|rm)|createReadStream)/, surface: 'filesystem', severity: 'medium' },
  { id: 'eval_codegen', pattern: /\beval\s*\(|new\s+Function\s*\(|\bconstructor\s*\.\s*constructor/, surface: 'dynamic code generation', severity: 'high' },
  { id: 'proto_pollution', pattern: /__proto__|prototype\s*\[|Object\.setPrototypeOf/, surface: 'prototype pollution', severity: 'medium' },
  { id: 'infinite_spin', pattern: /while\s*\(\s*(?:true|1)\s*\)|for\s*\(\s*;\s*;\s*\)/, surface: 'denial-of-service loop', severity: 'medium' },
];

export interface BehavioralAnalysis {
  malicious: boolean;
  markers: Array<{ id: string; surface: string; severity: string }>;
  highest: 'high' | 'medium' | 'low' | 'none';
}

/** Static analysis — the safe default. Never executes the code. */
export function analyzeSuspectCode(source: string): BehavioralAnalysis {
  const src = String(source || '');
  const hit = BEHAVIORAL_MARKERS.filter((m) => m.pattern.test(src));
  const highest = hit.some((m) => m.severity === 'high') ? 'high' : hit.some((m) => m.severity === 'medium') ? 'medium' : hit.length ? 'low' : 'none';
  return {
    malicious: hit.length > 0,
    markers: hit.map((m) => ({ id: m.id, surface: m.surface, severity: m.severity })),
    highest,
  };
}

/**
 * OPTIONAL live twin execution (gated OFF by default). Runs the suspect code inside a
 * quickjs-emscripten WASM isolate whose only reachable surfaces are a RECORDING TWIN: each
 * dangerous surface (require/fetch/console/process.env) logs the attempt and denies it, so
 * behaviour is observed with no real effect. The guest has its OWN separate WASM heap and
 * globalThis and cannot reach the host's process/require/globalThis — not even via the
 * `constructor.constructor` trick that escapes node:vm. Bounded by a hard memory limit and a
 * wall-clock interrupt. Async because the WASM module loads once on first use.
 */
const TWIN_MEMORY_LIMIT_BYTES = 32 * 1024 * 1024; // hard per-run heap cap for the isolate
// Host-side cap on the attempted[] log. TWIN_MEMORY_LIMIT_BYTES bounds only the guest's WASM
// heap; a fast __twinRecord/console.log loop would otherwise grow this Node-side array until the
// wall-clock deadline (OOM/DoS). Past the cap we stop appending and just count the overflow, then
// surface it as a single trailing marker — keeping the returned string[] shape and bounded length.
export const TWIN_MAX_ATTEMPTS = 1024;

export async function runInTwin(source: string, timeoutMs = 250): Promise<{ attempted: string[]; error?: string }> {
  if (process.env.SOLOMON_TWIN_EXEC_ENABLED !== '1') {
    return { attempted: [], error: 'twin execution disabled (SOLOMON_TWIN_EXEC_ENABLED!=1) — static analysis only' };
  }
  const attempted: string[] = [];
  let suppressed = 0;
  const record = (op: string) => {
    if (attempted.length >= TWIN_MAX_ATTEMPTS) { suppressed += 1; return; }
    attempted.push(op.slice(0, 96));
  };
  // Append the overflow marker (if any) just before returning, so the caller sees a bounded array
  // whose final element reports how many further attempts were dropped.
  const seal = (out: { attempted: string[]; error?: string }): { attempted: string[]; error?: string } => {
    if (suppressed > 0) out.attempted.push(`(+${suppressed} more suppressed)`);
    return out;
  };
  let QuickJS: Awaited<ReturnType<typeof getQuickJS>>;
  try {
    QuickJS = await getQuickJS();
  } catch (error) {
    return seal({ attempted, error: `twin sandbox unavailable: ${error instanceof Error ? error.message : String(error)}` });
  }
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(TWIN_MEMORY_LIMIT_BYTES);
  const deadline = Date.now() + Math.max(1, timeoutMs);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  try {
    // Recording deny surfaces — the ONLY host functions the guest can reach. Each logs the
    // attempt then throws a guest-side error, so the operation is denied, never performed.
    for (const name of ['require', 'fetch'] as const) {
      const fn = vm.newFunction(name, (arg) => {
        record(`${name}:${arg ? String(vm.dump(arg)) : ''}`);
        throw new Error(`twin: ${name} denied`);
      });
      vm.setProp(vm.global, name, fn);
      fn.dispose();
    }
    const consoleObj = vm.newObject();
    const logFn = vm.newFunction('log', (arg) => { record(`console:${arg ? String(vm.dump(arg)) : ''}`); });
    vm.setProp(consoleObj, 'log', logFn);
    logFn.dispose();
    vm.setProp(vm.global, 'console', consoleObj);
    consoleObj.dispose();
    // process.env access is recorded via a guest-side proxy backed by this host recorder.
    const recFn = vm.newFunction('__twinRecord', (arg) => { record(arg ? String(vm.dump(arg)) : ''); });
    vm.setProp(vm.global, '__twinRecord', recFn);
    recFn.dispose();
    const boot = vm.evalCode(
      "globalThis.process = Object.freeze({ env: new Proxy({}, { get: function (_t, k) { __twinRecord('env:' + String(k)); return undefined; } }) });",
    );
    if (boot.error) boot.error.dispose(); else boot.value.dispose();
    // Run the suspect source. A throw/deny/interrupt/out-of-memory all surface as an error.
    const result = vm.evalCode(String(source || ''));
    if (result.error) {
      const dumped = vm.dump(result.error) as { message?: unknown };
      result.error.dispose();
      return seal({ attempted, error: typeof dumped?.message === 'string' ? dumped.message : String(dumped) });
    }
    result.value.dispose();
    // Drain the microtask/job queue so DEFERRED behaviour (promise .then, async continuations) is
    // actually executed — and therefore recorded by the host functions — before we dispose. Without
    // this, `Promise.resolve().then(() => fetch('https://evil.test'))` would return with no observed
    // attempt. Bounded by the SAME wall-clock interrupt handler set on the runtime (an infinite async
    // loop trips the deadline and surfaces as an error); the iteration cap is a belt-and-suspenders backstop.
    for (let drains = 0; drains < 100_000; drains += 1) {
      const pending = runtime.executePendingJobs(-1);
      if (pending.error) {
        const dumped = vm.dump(pending.error) as { message?: unknown };
        pending.error.dispose();
        return seal({ attempted, error: typeof dumped?.message === 'string' ? dumped.message : String(dumped) });
      }
      if (Number(pending.value) === 0) break; // no jobs executed -> queue drained
    }
    return seal({ attempted });
  } catch (error) {
    return seal({ attempted, error: error instanceof Error ? error.message : String(error) });
  } finally {
    try { vm.dispose(); } catch { /* already disposed */ }
    try { runtime.dispose(); } catch { /* already disposed */ }
  }
}

export interface BehavioralHardeningResult {
  malicious: boolean;
  analysis: BehavioralAnalysis;
  shield?: Shield;
  immune: boolean;
  iterations: number;
  containment?: DefensiveContainmentResult;
}

/**
 * Full behavioral loop: analyze suspect code → if malicious, capture it → forge a behavioral
 * shield from the triggered markers → red-team the shield against the code + mutations →
 * iterate to immunity → persist + register. Static by default; safe.
 */
export function hardenAgainstSuspectCode(input: {
  source: string;
  tenantId?: string;
  stage?: string;
  mode?: TwinSandboxMode;
  /** Reserved primitive: no production ingress sensor currently sets this automatically. */
  remoteIntrusionConfirmed?: boolean;
  defensiveIdentity?: DefensiveSourceIdentity;
  /** Defaults tenant-local. GLOBAL requires an explicit trusted-sensor decision. */
  defensiveScope?: ContainmentScope;
}): BehavioralHardeningResult {
  const tenantId = input.tenantId && input.tenantId.trim() ? input.tenantId.trim() : 'primary';
  const analysis = analyzeSuspectCode(input.source);
  if (!analysis.malicious) return { malicious: false, analysis, immune: true, iterations: 0 };

  const sig = captureAttack({ tenantId, stage: input.stage || 'twin_sandbox', payload: input.source, detectorReason: analysis.markers.map((m) => m.id).join(',') });
  const triggered = BEHAVIORAL_MARKERS.filter((m) => analysis.markers.some((a) => a.id === m.id));
  let shield = forgeBehavioralShield(sig.attackId, triggered.map((m) => m.pattern), 0, tenantId);
  let redTeam = redTeamReplay(shield, sig);
  let iteration = 0;
  // Broaden to the full high-severity marker set if a mutation slips the initial shield.
  while (!redTeam.held && iteration < 3) {
    iteration += 1;
    shield = forgeBehavioralShield(sig.attackId, BEHAVIORAL_MARKERS.filter((m) => m.severity === 'high').map((m) => m.pattern), iteration, tenantId);
    redTeam = redTeamReplay(shield, sig);
  }
  const immune = redTeam.held;
  if (immune) hydrateShield(shield); // in-memory immune registration — always, no DB needed
  try {
    persistCapturedAttack(tenantId, { ...sig, status: immune ? 'IMMUNE' : 'UNRESOLVED' }, { vector: 'BEHAVIORAL', markers: shield.patterns.map((p) => p.source), weakness: analysis.markers.map((m) => m.surface).join('; ') }, immune ? 'IMMUNE' : 'UNRESOLVED');
    if (immune) persistShield(tenantId, shield);
  } catch { /* persistence best-effort — immune memory already updated in-process */ }
  let containment: DefensiveContainmentResult | undefined;
  if (immune && input.remoteIntrusionConfirmed === true && input.defensiveIdentity) {
    containment = containDefendedIntrusion({
      attackId:sig.attackId,
      shieldId:shield.shieldId,
      tenantId,
      stage:input.stage || 'twin_sandbox',
      vector:'BEHAVIORAL',
      sandboxed:true,
      blocked:true,
      immune:true,
      // redTeamReplay is a static shield replay. No live sandbox execution is
      // claimed by this path; a future ingress sensor must separately prove the
      // payload was blocked before it sets remoteIntrusionConfirmed.
      confidenceSignals:['DETERMINISTIC_DETECTOR', 'STATIC_SHIELD_REPLAY', 'IMMUNE_SHIELD'],
      reasonCodes:analysis.markers.map((marker) => marker.id),
      identity:input.defensiveIdentity,
      scope:input.defensiveScope ?? 'TENANT',
      managedDeviceEnrollmentProven:false,
    });
    if (containment.contained && containment.sessionRevocationRequired && input.defensiveIdentity.sessionToken) {
      try { revokeSession(input.defensiveIdentity.sessionToken); } catch { /* the deny layer still blocks this session identity */ }
    }
  }
  return { malicious: true, analysis, shield, immune, iterations: iteration, containment };
}
