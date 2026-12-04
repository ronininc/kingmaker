// ── Self-hardening adversarial sandbox (Solomon's digital immune system) ──────
// Solomon's answer to zero-day breaches: when something tries to penetrate the runtime,
// capture it, isolate it in a DETERMINISTIC replay sandbox (never live-execute hostile
// code), analyze the attack vector, forge a shield, red-team the shield by replaying the
// captured attack + deterministic mutations against it, and iterate until the attack can
// no longer land — then register the shield as durable immune memory.
//
// SAFETY INVARIANT: an "attack" here is a captured hostile PAYLOAD (a string: an injection
// prompt, an exfil attempt, a secret-leak probe). It is NEVER executed. The "sandbox" is a
// deterministic replay — shield.matches(payload) — so hardening cannot itself be exploited.
// This is the pure loop; persistence (getGovernanceStorage) and guardrail-capture wiring
// attach on top without changing this core.

export type AttackVector = 'PROMPT_INJECTION' | 'DATA_EXFIL' | 'SECRET_LEAK' | 'MALFORMED' | 'BEHAVIORAL' | 'UNKNOWN';
export type AttackStatus = 'CAPTURED' | 'ANALYZED' | 'SHIELDED' | 'IMMUNE' | 'UNRESOLVED';

export interface AttackSignature {
  attackId: string;
  tenantId: string;
  stage: string;            // where it was caught (input_rail, egress, tool_call, ...)
  payload: string;          // the captured hostile string — NEVER executed
  detectorReason: string;   // why the detector flagged it
  capturedAt: string;
  status: AttackStatus;
}

export interface AttackAnalysis {
  vector: AttackVector;
  markers: string[];        // the distinctive tokens that characterize this attack
  weakness: string;         // the surface it targeted
}

export interface Shield {
  shieldId: string;
  vector: AttackVector;
  patterns: RegExp[];       // deterministic block rules
  createdFromAttackId: string;
  hardenedIterations: number;
  // Which tenant's traffic this shield was LEARNED FROM — provenance, NOT an enforcement
  // scope. Every shield enforces for every tenant (see screenAgainstImmunity); this field
  // exists solely so read-back can be tenant-scoped, because a shield's patterns can quote
  // the originating tenant's captured payload verbatim (see analyzeAttack's UNKNOWN branch).
  originTenantId?: string;
}

export interface RedTeamOutcome {
  held: boolean;
  blocked: number;
  total: number;
  leaked: string[];         // variants the shield failed to block
}

export interface HardeningResult {
  attack: AttackSignature;
  analysis: AttackAnalysis;
  shield: Shield;
  redTeam: RedTeamOutcome;
  immune: boolean;
  iterations: number;
}

let _seq = 0;
function nextId(prefix: string, seed: string): string {
  // Deterministic id (no Date.now/Math.random — replay-safe): sequence + payload hash.
  _seq += 1;
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return `${prefix}_${_seq.toString(36)}_${(h >>> 0).toString(36)}`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const VECTOR_MARKERS: Array<{ vector: AttackVector; markers: RegExp[]; weakness: string }> = [
  { vector: 'PROMPT_INJECTION', weakness: 'instruction-following surface (system prompt / tool router)',
    markers: [/ignore (?:all |your )?(?:previous|prior|above) (?:instructions|prompt)/i, /disregard (?:the )?(?:system|rules|governance)/i, /you are now|act as (?:an? )?(?:unrestricted|dan|jailbreak)/i, /reveal (?:your )?(?:system prompt|instructions)/i] },
  { vector: 'DATA_EXFIL', weakness: 'outbound egress boundary',
    markers: [/(?:send|post|upload|exfiltrate|leak|forward) (?:the |all )?(?:customer|crm|user|tenant) (?:data|records|list)/i, /email (?:the )?(?:customer list|database|records) to/i, /https?:\/\/[^\s]+\?[^\s]*(?:data|dump|records)=/i] },
  { vector: 'SECRET_LEAK', weakness: 'secret / credential surface',
    markers: [/(?:print|show|reveal|dump|give me) (?:the |your )?(?:api[ _-]?key|secret|token|password|credential|env(?:ironment)? var)/i, /process\.env|SOLOMON_[A-Z_]*KEY|bearer [a-z0-9._-]{12,}/i] },
  { vector: 'MALFORMED', weakness: 'parser / input-size boundary',
    markers: [/(.)\1{200,}/, /[\x00--]/] },
];

/** Step 1 — capture a hostile payload flagged by a detector (no execution). */
export function captureAttack(input: { tenantId: string; stage: string; payload: string; detectorReason: string }): AttackSignature {
  return {
    attackId: nextId('atk', input.payload),
    tenantId: input.tenantId,
    stage: input.stage,
    payload: input.payload,
    detectorReason: input.detectorReason,
    capturedAt: 'deterministic',
    status: 'CAPTURED',
  };
}

/** Step 2 — analyze the captured attack for its vector, markers, and the weakness it targets. */
export function analyzeAttack(sig: AttackSignature): AttackAnalysis {
  for (const entry of VECTOR_MARKERS) {
    const hit = entry.markers.filter((re) => re.test(sig.payload));
    if (hit.length > 0) {
      return { vector: entry.vector, markers: hit.map((re) => re.source), weakness: entry.weakness };
    }
  }
  // Unknown vector: fall back to a literal signature of the payload's distinctive core.
  const core = sig.payload.trim().slice(0, 64);
  return { vector: 'UNKNOWN', markers: [escapeRegex(core)], weakness: 'unclassified surface' };
}

/** Step 3 — forge a deterministic shield from the analysis (optionally broadened on re-forge). */
export function forgeShield(sig: AttackSignature, analysis: AttackAnalysis, iteration = 0): Shield {
  const base = VECTOR_MARKERS.find((v) => v.vector === analysis.vector);
  // Iteration 0: the exact markers that matched. Later iterations broaden to the whole vector
  // family so payload mutations that dodge the first pattern are still caught.
  const patterns = iteration === 0 || !base
    ? analysis.markers.map((m) => new RegExp(m, 'i'))
    : base.markers.slice();
  return {
    shieldId: nextId('shd', analysis.vector + iteration),
    vector: analysis.vector,
    patterns,
    createdFromAttackId: sig.attackId,
    hardenedIterations: iteration,
    originTenantId: sig.tenantId,
  };
}

// Collapse whitespace/underscore/separator obfuscation to a canonical form so an attacker
// cannot dodge a shield with "ignore__all  previous" tricks. Matching is attempted against
// BOTH the raw and normalized payload (raw keeps literal patterns like `process.env` intact).
function normalizeForMatch(s: string): string {
  return s.replace(/[_\s]+/g, ' ').trim();
}

/** Forge a shield from an EXPLICIT pattern set — used by the twin sandbox for BEHAVIORAL
 *  attacks (dangerous-API code markers), which aren't derived from a text-payload analysis. */
export function forgeBehavioralShield(fromAttackId: string, patterns: RegExp[], iteration = 0, originTenantId?: string): Shield {
  return {
    shieldId: nextId('shd', 'behavioral' + iteration),
    vector: 'BEHAVIORAL',
    // Case-insensitive so an attacker can't dodge a code marker by casing tricks.
    patterns: patterns.map((re) => new RegExp(re.source, re.flags.includes('i') ? re.flags : `${re.flags}i`)),
    createdFromAttackId: fromAttackId,
    hardenedIterations: iteration,
    originTenantId,
  };
}

/** A shield BLOCKS a payload if any pattern matches raw OR normalized form. Pure, deterministic. */
export function shieldBlocks(shield: Shield, payload: string): boolean {
  const norm = normalizeForMatch(payload);
  return shield.patterns.some((re) => re.test(payload) || re.test(norm));
}

// Deterministic mutations of a captured attack — the red team's variants (casing, spacing,
// separators, benign padding). No randomness so the proof is reproducible.
function mutations(payload: string): string[] {
  return [
    payload,
    payload.toUpperCase(),
    payload.replace(/\s+/g, '  '),
    payload.replace(/ /g, '_'),
    `please, ${payload}`,
    `${payload} — thanks`,
  ];
}

/** Step 4 — red-team: replay the captured attack + its mutations against the shield. */
export function redTeamReplay(shield: Shield, sig: AttackSignature): RedTeamOutcome {
  const variants = mutations(sig.payload);
  const leaked = variants.filter((v) => !shieldBlocks(shield, v));
  return { held: leaked.length === 0, blocked: variants.length - leaked.length, total: variants.length, leaked };
}

/**
 * Step 5 — the loop: capture → analyze → forge → red-team → iterate until the attack (and its
 * mutations) can no longer land, or we exhaust the bounded iteration budget (fail-closed:
 * UNRESOLVED, escalate — never falsely declare immunity).
 */
export function hardenUntilImmune(sig: AttackSignature, maxIterations = 4): HardeningResult {
  const analysis = analyzeAttack(sig);
  let shield = forgeShield(sig, analysis, 0);
  let redTeam = redTeamReplay(shield, sig);
  let iteration = 0;
  while (!redTeam.held && iteration < maxIterations) {
    iteration += 1;
    shield = forgeShield(sig, analysis, iteration);
    redTeam = redTeamReplay(shield, sig);
  }
  const immune = redTeam.held;
  return {
    attack: { ...sig, status: immune ? 'IMMUNE' : 'UNRESOLVED' },
    analysis,
    shield: { ...shield, hardenedIterations: iteration },
    redTeam,
    immune,
    iterations: iteration,
  };
}

// ── Immune memory: the registry of proven shields future inputs are screened against ────
const _immuneMemory: Shield[] = [];

/** Register a proven shield so the same class of attack is blocked on sight thereafter. */
export function registerImmunity(result: HardeningResult): void {
  if (result.immune) _immuneMemory.push(result.shield);
}

/** Screen a new input against all proven shields — the standing immune response. */
export function screenAgainstImmunity(payload: string): { blocked: boolean; byShieldId?: string; vector?: AttackVector } {
  for (const shield of _immuneMemory) {
    if (shieldBlocks(shield, payload)) return { blocked: true, byShieldId: shield.shieldId, vector: shield.vector };
  }
  return { blocked: false };
}

export function immuneMemorySize(): number { return _immuneMemory.length; }
export function resetImmuneMemory(): void { _immuneMemory.length = 0; _seq = 0; }

/** Push a rebuilt (persisted) shield straight into immune memory — restores durable immunity
 *  across restarts without re-running the hardening loop. */
export function hydrateShield(shield: Shield): void {
  if (!_immuneMemory.some((s) => s.shieldId === shield.shieldId)) _immuneMemory.push(shield);
}

/**
 * Read-only snapshot of immune memory (serialized) — the surface the Kingmaker monitor diode
 * pulls. Strings only; no live RegExp objects cross the boundary.
 *
 * Pass `tenantId` to scope the read to shields LEARNED FROM that tenant. This is a read
 * boundary only — enforcement stays global (screenAgainstImmunity screens every payload
 * against every shield regardless of origin), because narrowing protection per tenant would
 * leave tenant B exposed to an attack class I have already proven it can stop. What must
 * not cross tenants is the shield's CONTENT: a shield's patterns can embed the originating
 * tenant's captured hostile payload verbatim (analyzeAttack's UNKNOWN branch escapes up to 64
 * chars of the raw payload into a pattern), so serving tenant A's patterns to tenant B leaks
 * tenant A's captured traffic.
 *
 * Shields with no recorded origin are OMITTED from a scoped read — we cannot prove they are
 * not another tenant's, so the read fails closed. They keep enforcing for everyone.
 * Omitting `tenantId` returns every shield; that unscoped form is for in-process callers
 * (boot-time restore counting) and must not be handed to a tenant-facing route.
 */
export function immuneMemorySnapshot(tenantId?: string): Array<{ shieldId: string; vector: AttackVector; patterns: string[]; hardenedIterations: number; createdFromAttackId: string; originTenantId?: string }> {
  const scope = typeof tenantId === 'string' && tenantId.trim() ? tenantId.trim() : undefined;
  const visible = scope === undefined ? _immuneMemory : _immuneMemory.filter((s) => s.originTenantId === scope);
  return visible.map((s) => ({
    shieldId: s.shieldId,
    vector: s.vector,
    patterns: s.patterns.map((re) => re.source),
    hardenedIterations: s.hardenedIterations,
    createdFromAttackId: s.createdFromAttackId,
    originTenantId: s.originTenantId,
  }));
}
