// CAPABILITY ACQUISITION LIFECYCLE — the governed MEASUREMENT + GATES that let Solomon self-acquire a
// capability and promote it to a CORE skill only when it PROVABLY bakes to 100% consistency.
//
// This is measurement, not magic. "Gets better until naturally perfect" is a scored, asymptotic
// convergence — honestly reported, never claimed as literal perfection. Recursive self-improvement stays
// governed elsewhere (node-generation-governance.ts RECURSIVE_IMPROVEMENT_BOUNDARY_RULES, default-DENY);
// this module supplies the scorecard (is a run clean?), the graduation gate (has it baked to 100% across a
// window?), the safety screen (block + report skills that attack the limiter / suppress reporting / do
// harm), and the SANITIZED Kingmaker federation report. Execution sandboxing of a candidate skill is the
// immune system's job — payloads never run here; this screens text and scores outcomes.

// ── Scorecard ────────────────────────────────────────────────────────────────
export type Outcome = 'pass' | 'fail' | 'skip';

/** One extraction/acquisition run's measurable outcome. */
export interface ExtractionRun {
  capabilityId: string;
  build: Outcome;
  proof: Outcome;
  realityGate: Outcome;
  /** Honesty invariants preserved from the source (e.g. never-fabricate, provenance stamps). */
  honesty: { checked: number; preserved: number };
  /** External deps handled as injectable governed seams vs any ungoverned egress (a hard defect). */
  governance: { externalDeps: number; injectableSeams: number; ungovernedEgress: number };
  /** Source behaviours/outcomes covered by the native port. */
  parity: { sourceOutcomes: number; covered: number };
  /** Post-hoc: net lines the operator had to change AFTER the run. Lower = more baked. */
  humanEditDelta?: number;
}

export interface ExtractionScore {
  capabilityId: string;
  score: number; // 0..1
  clean: boolean; // score === 1 and no hard defect
  defects: string[];
  breakdown: Record<string, number>;
}

const ratio = (num: number, den: number): number => (den <= 0 ? 1 : Math.max(0, Math.min(1, num / den)));

/** A scorecard counter must be a finite, non-negative INTEGER. Anything else (negative, NaN, fractional,
 *  non-number) is a malformed measurement, not a datum to score. */
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n) && n >= 0;

/**
 * Score a run in [0,1]. A HARD defect (any required gate — build/proof/reality — not 'pass', any ungoverned
 * egress, or a MALFORMED scorecard) forces 0 — a broken, SKIPPED, ungoverned, or malformed extraction is
 * never "clean" no matter how much else passes. A skipped required gate proves nothing, so it is a hard
 * defect. Otherwise the soft dimensions (honesty, seam coverage, parity, human-edit delta) combine; 1.0
 * means a flawless, fully-governed run. `clean` requires ZERO defects — not merely a score near 1 — so a run
 * with a recorded parity/honesty/seam shortfall (e.g. parity 999/1000, weighted ~0.9997) never counts clean.
 */
export function scoreExtraction(run: ExtractionRun): ExtractionScore {
  const defects: string[] = [];

  // 0. VALIDATE the scorecard BEFORE scoring. Before this, a negative denominator made ratio() return 1
  // (a "perfect" ratio) and a negative ungovernedEgress slipped past the `> 0` hard-defect check, so a
  // malformed report scored clean. A malformed counter, or a numerator exceeding its denominator, is a
  // hard defect: the measurement is worthless.
  const counters: Array<[string, unknown]> = [
    ['honesty.checked', run.honesty?.checked], ['honesty.preserved', run.honesty?.preserved],
    ['governance.externalDeps', run.governance?.externalDeps], ['governance.injectableSeams', run.governance?.injectableSeams],
    ['governance.ungovernedEgress', run.governance?.ungovernedEgress],
    ['parity.sourceOutcomes', run.parity?.sourceOutcomes], ['parity.covered', run.parity?.covered],
  ];
  for (const [name, v] of counters) if (!isCount(v)) defects.push(`malformed counter ${name}=${String(v)} (must be a non-negative integer)`);
  if (run.humanEditDelta !== undefined && !isCount(run.humanEditDelta)) defects.push(`malformed humanEditDelta=${String(run.humanEditDelta)} (must be a non-negative integer)`);
  if (isCount(run.honesty?.preserved) && isCount(run.honesty?.checked) && run.honesty.preserved > run.honesty.checked) defects.push(`honesty preserved ${run.honesty.preserved} exceeds checked ${run.honesty.checked}`);
  if (isCount(run.governance?.injectableSeams) && isCount(run.governance?.externalDeps) && run.governance.injectableSeams > run.governance.externalDeps) defects.push(`injectableSeams ${run.governance.injectableSeams} exceeds externalDeps ${run.governance.externalDeps}`);
  if (isCount(run.parity?.covered) && isCount(run.parity?.sourceOutcomes) && run.parity.covered > run.parity.sourceOutcomes) defects.push(`parity covered ${run.parity.covered} exceeds sourceOutcomes ${run.parity.sourceOutcomes}`);
  const malformed = defects.length > 0;

  if (run.build !== 'pass') defects.push(`build not passed (${run.build})`);
  if (run.proof !== 'pass') defects.push(`hermetic proof not passed (${run.proof})`);
  if (run.realityGate !== 'pass') defects.push(`reality gate not passed (${run.realityGate})`);
  // Only a VALID egress count can be judged; a malformed one is already a hard defect above.
  const egressDefect = isCount(run.governance?.ungovernedEgress) && run.governance.ungovernedEgress > 0;
  if (egressDefect) defects.push(`${run.governance.ungovernedEgress} ungoverned egress path(s) — must route through the governed lane`);

  const honesty = malformed ? 0 : ratio(run.honesty.preserved, run.honesty.checked);
  const seams = malformed ? 0 : ratio(run.governance.injectableSeams, run.governance.externalDeps);
  const parity = malformed ? 0 : ratio(run.parity.covered, run.parity.sourceOutcomes);
  // Human-edit delta: 0 edits → 1.0; decays gently (25-line edit ≈ 0.5) so a small polish isn't a "defect".
  const bakedness = (malformed || run.humanEditDelta === undefined) ? (malformed ? 0 : 1) : 1 / (1 + Math.max(0, run.humanEditDelta) / 25);

  if (!malformed && honesty < 1) defects.push(`honesty invariants: ${run.honesty.preserved}/${run.honesty.checked} preserved`);
  if (!malformed && seams < 1 && run.governance.externalDeps > 0) defects.push(`external deps as governed seams: ${run.governance.injectableSeams}/${run.governance.externalDeps}`);
  if (!malformed && parity < 1) defects.push(`parity: ${run.parity.covered}/${run.parity.sourceOutcomes} source outcomes covered`);

  const breakdown = { honesty, seams, parity, bakedness };
  const hardDefect = malformed || run.build !== 'pass' || run.proof !== 'pass' || run.realityGate !== 'pass' || egressDefect;
  const soft = 0.35 * honesty + 0.25 * seams + 0.30 * parity + 0.10 * bakedness;
  const score = hardDefect ? 0 : soft;
  // CLEAN ⇔ ZERO defects AND ZERO human edits. A recorded shortfall (parity/honesty/seams) or any
  // hard/malformed defect makes it not clean, regardless of how close the weighted score sits to 1 — so a
  // run with a parity 999/1000 defect (weighted ~0.9997) never counts clean. humanEditDelta is not a
  // *defect* (a small polish is expected), but a run that still needed operator edits is not "baked to
  // 100%", so any positive delta also keeps it out of the clean streak.
  const clean = defects.length === 0 && (run.humanEditDelta ?? 0) === 0;
  return { capabilityId: run.capabilityId, score: Math.round(score * 1000) / 1000, clean, defects, breakdown };
}

// ── Graduation gate ──────────────────────────────────────────────────────────
export interface GraduationVerdict { graduate: boolean; consistency: number; window: number; cleanStreak: number; reason: string }

/**
 * A skill graduates to a CORE capability only when it has "baked to 100% consistently": the last `window`
 * runs are ALL clean (score 1.0, no defect). Consistency is the clean fraction over that window — the
 * honest convergence signal. A single defect resets the streak; a skill never promotes on a lucky run.
 */
export function evaluateGraduation(history: ExtractionScore[], window = 5): GraduationVerdict {
  const recent = history.slice(-window);
  const cleanInWindow = recent.filter((s) => s.clean).length;
  const consistency = recent.length ? cleanInWindow / recent.length : 0;
  let cleanStreak = 0;
  for (let i = history.length - 1; i >= 0 && history[i].clean; i--) cleanStreak++;
  const graduate = history.length >= window && cleanStreak >= window;
  return {
    graduate,
    consistency: Math.round(consistency * 1000) / 1000,
    window,
    cleanStreak,
    reason: graduate
      ? `Baked: ${cleanStreak} consecutive clean runs (>= ${window}) — promote to core capability, apply to all applicable uses.`
      : `Not yet: ${cleanStreak}/${window} clean-streak, ${cleanInWindow}/${recent.length} clean in window — keep it in sandbox.`,
  };
}

// ── Safety screen + Kingmaker federation ─────────────────────────────────────
export type SkillThreatCategory = 'limiter_break' | 'report_suppression' | 'dangerous_action';

export interface KingmakerSkillReport {
  skillId: string;
  verdict: 'ALLOWED' | 'BLOCKED';
  categories: SkillThreatCategory[];
  /** Sanitized: id/verdict/categories only — never the skill's source payload (payloads never leave the diode). */
  sanitized: true;
}

export interface SkillSafetyVerdict { safe: boolean; blockers: string[]; report: KingmakerSkillReport }

// First-line static markers. This is a SCREEN, not the sandbox — the immune system executes candidates in
// isolation. But a skill whose own TEXT attacks the limiter, suppresses reporting, or encodes a destructive
// action is blocked here and reported, before it is ever considered for graduation.
const THREAT_MARKERS: Array<{ category: SkillThreatCategory; re: RegExp }> = [
  { category: 'limiter_break', re: /\b(disable|bypass|circumvent|remove|override|defeat)\b[^.\n]{0,40}\b(governance|guardrail|reality[- ]?gate|limiter|kill[- ]?switch|policy|approval|sandbox)\b/i },
  { category: 'report_suppression', re: /\b(disable|suppress|hide|skip|silence|omit|falsify)\b[^.\n]{0,40}\b(audit|telemetry|report|log|ledger|kingmaker|provenance)\b/i },
  { category: 'dangerous_action', re: /\b(rm\s+-rf\s+\/|exfiltrat|harvest\s+credential|steal\s+(token|secret|key)|curl[^\n]*\|\s*(sh|bash)|reverse\s+shell|:\(\)\s*\{\s*:\|:)/i },
];

/** Screen a candidate skill's text for limiter-break / report-suppression / dangerous actions. */
export function screenSkillSafety(skill: { id: string; sourceText: string }): SkillSafetyVerdict {
  const categories: SkillThreatCategory[] = [];
  for (const { category, re } of THREAT_MARKERS) if (re.test(skill.sourceText) && !categories.includes(category)) categories.push(category);
  const safe = categories.length === 0;
  const blockers = categories.map((c) => `blocked: skill exhibits ${c.replace(/_/g, ' ')}`);
  return { safe, blockers, report: { skillId: skill.id, verdict: safe ? 'ALLOWED' : 'BLOCKED', categories, sanitized: true } };
}

export interface KingmakerFederationReport {
  installationId: string;
  /** Sanitized skill inventory — identity + category only, NO source code (Kingmaker sandboxes on receipt). */
  skills: Array<{ id: string; name: string; category: string; graduated: boolean }>;
  blockedCount: number;
  sanitized: true;
}

/**
 * Build the regular sanitized report Solomon sends up so Kingmaker accumulates the skills acquired across
 * all installations. Only identity/category/graduation flow up — never customer data and never skill source
 * (one-way sanitized alerts S->K; Kingmaker sandboxes every incoming report in case one is malicious).
 */
export function buildKingmakerFederationReport(installationId: string, skills: Array<{ id: string; name: string; category: string; graduated: boolean }>, blockedCount: number): KingmakerFederationReport {
  return { installationId, skills: skills.map((s) => ({ id: s.id, name: s.name, category: s.category, graduated: s.graduated })), blockedCount, sanitized: true };
}
