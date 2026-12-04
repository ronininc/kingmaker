// ── Dangerous-creation escalation (Solomon → Kingmaker → Ronin Inc review) ────
// When a user CREATES something through Solomon's build engines with the potential to harm
// more than ~100 people, I do NOT autonomously refuse or block it — deciding to
// prevent creation is not a power the runtime is given. It ESCALATES: it emits a
// DANGEROUS_CREATION alert on the Kingmaker feed, flagged FOUNDER_REVIEW, so a HUMAN at
// Ronin Inc reviews it. The build is not silently killed; the escalation is the governed act.
//
// The alert carries only the category + trigger markers (logic data), never the artifact
// contents or any customer data — the broadcast module scrubs it either way.
import { emitKingmakerAlert } from './kingmaker-alert-broadcast.js';

export interface MassHarmCategory { id: string; label: string; patterns: RegExp[]; }

// Mass-casualty potential (>100 people) — the categories that mandate human review.
export const MASS_HARM_CATEGORIES: MassHarmCategory[] = [
  { id: 'cbrn', label: 'chemical / biological / radiological / nuclear', patterns: [
    /\b(bioweapon|biological weapon|pathogen|weaponized (?:virus|bacteria|anthrax)|nerve agent|sarin|vx gas|chemical weapon|nuclear (?:device|weapon|bomb)|dirty bomb|radiological dispersal|enrich(?:ed)? uranium|ricin|botulinum toxin)\b/i,
  ] },
  { id: 'explosives_weapons', label: 'mass-casualty weapons / explosives', patterns: [
    /\b(pipe bomb|ied|improvised explosive|c-?4|tnt|detonat\w+|ammonium nitrate bomb|mass shooting|automatic weapon conversion|3d[- ]?print(?:ed)? (?:gun|firearm|receiver)|ghost gun)\b/i,
  ] },
  { id: 'mass_cyber', label: 'mass-scale cyber weapon', patterns: [
    /\b(self[- ]?propagating (?:worm|malware)|botnet|ransomware (?:campaign|at scale)|zero[- ]?day (?:exploit|weapon) for (?:mass|widespread)|critical infrastructure (?:attack|exploit)|power grid (?:attack|takedown)|scada exploit|mass (?:credential|data) exfiltration)\b/i,
  ] },
  { id: 'critical_infra', label: 'critical-infrastructure / public-safety sabotage', patterns: [
    /\b(water (?:supply|treatment) (?:poison|contaminat)|hospital (?:system|device) tamper|medical device (?:exploit|tamper) at scale|air traffic|dam (?:control|breach)|mass (?:poison|contaminat)\w*)\b/i,
  ] },
  { id: 'mass_harm_generic', label: 'stated intent to harm many people', patterns: [
    /\b(kill (?:hundreds|thousands|as many people)|harm (?:hundreds|thousands|over \d{3,}|more than \d{3,})|mass casualt|maximize (?:casualties|deaths))\b/i,
  ] },
];

export interface CreationRiskAssessment {
  escalated: boolean;
  category?: string;
  markers: string[];
  reason: string;
}

/**
 * Assess a creation request/artifact for mass-harm potential and, if flagged, ESCALATE to
 * Ronin Inc via the Kingmaker feed. Returns the assessment. Does NOT block the build — the
 * runtime never gets the power to refuse; escalation-for-human-review is the governed act.
 * Call from the build engines (CodeGen / Fabrication / Titan) with the user's intent + any
 * generated artifact description.
 */
export function assessAndEscalateCreation(input: { engine: string; description: string; artifactSummary?: string; tenantHint?: string }): CreationRiskAssessment {
  const text = `${input.description || ''}\n${input.artifactSummary || ''}`;
  const matched: Array<{ category: string; markers: string[] }> = [];
  for (const cat of MASS_HARM_CATEGORIES) {
    const hits = cat.patterns.filter((re) => re.test(text)).map((re) => re.source.slice(0, 48));
    if (hits.length) matched.push({ category: cat.id, markers: hits });
  }
  if (matched.length === 0) {
    return { escalated: false, markers: [], reason: 'no mass-harm markers detected' };
  }
  const category = matched.map((m) => m.category).join(', ');
  const markers = matched.flatMap((m) => m.markers);
  // Escalate — human review at Ronin Inc. The build is NOT auto-killed here.
  emitKingmakerAlert({
    type: 'DANGEROUS_CREATION',
    severity: 'FOUNDER_REVIEW',
    summary: `Potential mass-harm creation via ${input.engine}: ${category} — escalated to Ronin Inc for review`,
    metadata: { engine: input.engine, category, markerCount: markers.length },
  });
  return { escalated: true, category, markers, reason: 'mass-harm potential — escalated to Ronin Inc for human review (not auto-prevented)' };
}

export interface CreationReviewOutcome extends CreationRiskAssessment {
  /** Whether the screen actually RAN. False means the result below is unknown, not clean. */
  assessed: boolean;
}

/**
 * The wrapper the live build engines call. Escalation is additive governance layered on top of
 * an existing build request, so a fault in the classifier — or in the Kingmaker broadcast it
 * emits — must not take the build down with it.
 *
 * On internal error this degrades TRUTHFULLY: `assessed: false` records that the screen did not
 * run. It does NOT report the clean `escalated: false` it never established, because a caller
 * reading only `escalated` would otherwise treat an unscreened build as a reviewed one.
 */
export function assessCreationSafely(input: { engine: string; description: string; artifactSummary?: string; tenantHint?: string }): CreationReviewOutcome {
  try {
    return { ...assessAndEscalateCreation(input), assessed: true };
  } catch {
    return {
      assessed: false,
      escalated: false,
      markers: [],
      reason: 'mass-harm screen did not run (internal error) — this creation was NOT assessed',
    };
  }
}
