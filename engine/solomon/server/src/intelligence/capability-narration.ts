// ── Person-like spoken narration of the capability scout's findings ───────────────────────────────
// The capability scout ([[capability-scout]]) discovers open-source abilities, license-gates and
// threat-scans them, and records a per-item `vocalDisclosure` — a correct but ROBOTIC recitation
// ("X. Benefit: …; Risk: …; activation requires your authority."). Operator direction: Solomon should
// speak these "as if a person giving suggestions" — name the few it actually stands behind and why,
// frame the rest honestly — not read the list back.
//
// This composes the observations into a person-like spoken summary. Doctrine ([[tss-prove-before-speak]],
// [[tss-local-loop-cloud-overflow-authority]]): the script is built LOCALLY (deterministic floor, always
// works, offline). A cloud brain MAY rephrase it warmer, but Solomon is the authority — the cloud text is
// VERIFIED against the observations and thrown out on any misrepresentation, and the true template speaks
// instead. The one lie that matters most here: NOTHING is ever activated without the owner — every
// observation is activationAuthority:'USER_REQUIRED' — so a narration may never claim it installed or
// switched anything on.

import type { CapabilityObservation } from '../runtime/capability-scout.js';

export interface CapabilityNarrationResult {
  narration: string;
  method: 'llm' | 'template';
  /** Why an LLM narration was rejected; empty when the LLM text was used (or none was offered). */
  violations: string[];
}

type Status = CapabilityObservation['status'];
const READY: Status[] = ['STAGED', 'CURRENT'];
const BLOCKED: Status[] = ['REJECTED', 'SECURITY_REVIEW_REQUIRED', 'UNAVAILABLE'];

/** A short, speakable name for an observation — the repo's last path segment (or its id). */
export function friendlyCapabilityName(obs: Pick<CapabilityObservation, 'repository' | 'id'>): string {
  const repo = String(obs.repository ?? '');
  const seg = repo.includes('/') ? repo.slice(repo.lastIndexOf('/') + 1) : repo;
  return (seg || String(obs.id ?? '')).trim();
}

function normalizeLicense(s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/[\s.]/g, '').replace(/-/g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word (case-insensitive) test — so a name like "thing" does not match inside "nothing". */
function mentionsName(haystack: string, name: string): boolean {
  if (!name) return false;
  return new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i').test(haystack);
}

const LICENSE_TOKENS = /\b(MIT|Apache(?:[-\s]?2(?:\.0)?)?|BSD(?:[-\s]?\d(?:[-\s]?clause)?)?|ISC|Zlib|Unlicense|CC0(?:[-\s]?1\.0)?|MPL(?:[-\s]?2(?:\.0)?)?|A?GPL(?:[-\s]?\d)?|proprietary|closed[-\s]?source|commercial[-\s]?license)\b/gi;
/** An activation VERB — the narration claiming Solomon turned a capability on. */
const ACTIVATION_VERB = /\b(installed|activated|enabled|switched on|switch on|turned on|turn on|deployed|now (?:live|active|running|enabled|installed))\b/i;
/** A negation / owner-authority cue that makes an activation-word sentence honest ("won't switch on until you say so"). */
const AUTHORITY_CUE = /(won'?t|will not|do(?:es)? not|don'?t|never|nothing|without your|until you|hasn'?t|haven'?t|not yet|your (?:go|say|authority|call)|require|need your|ask(?:ing)? (?:you|first)|only (?:when|if) you)/i;
/** A readiness cue — presenting a capability as vetted / recommended. */
const READY_CUE = /\b(ready|staged|vetted|put(?:ting)? forward|recommend|i'?d go with|clear to use|good to (?:go|use)|stand behind|lead(?:ing)? with|my pick)\b/i;
/** A rejection cue — marking a capability as set aside. */
const REJECT_CUE = /\b(set aside|didn'?t clear|did not clear|blocked|rejected|not recommend|threw out|throw out|under review|needs review|couldn'?t verify|unavailable|not ready)\b/i;

/** The deterministic, person-like narration — the floor the voice can never fall below. */
export function templateCapabilityNarration(observations: CapabilityObservation[]): string {
  const obs = observations ?? [];
  if (obs.length === 0) return '';

  const ready = obs.filter((o) => READY.includes(o.status));
  const worker = obs.filter((o) => o.status === 'WORKER_REQUIRED');
  const discovered = obs.filter((o) => o.status === 'DISCOVERED');
  const blocked = obs.filter((o) => BLOCKED.includes(o.status));
  const downloaded = obs.filter((o) => o.archivePath);

  const parts: string[] = [`Here's what I turned up scouting for new abilities.`];

  if (ready.length > 0) {
    const lead = ready[0];
    const why = (lead.pros?.[0] ?? `it adds ${lead.engine} capability`).replace(/\.$/, '');
    const lic = lead.license ? `, and it's ${lead.license}, so the license is clear` : '';
    parts.push(`The one I'd actually put forward is ${friendlyCapabilityName(lead)} — ${why}${lic}.`);
    if (ready.length > 1) {
      parts.push(`${ready.slice(1).map(friendlyCapabilityName).join(' and ')} ${ready.length === 2 ? 'is' : 'are'} vetted and staged too.`);
    }
    parts.push(`I've kept ${ready.length === 1 ? 'it' : 'them'} staged in quarantine — nothing switches on until you say so.`);
  }

  if (worker.length > 0) {
    parts.push(`${worker.map(friendlyCapabilityName).join(' and ')} ${worker.length === 1 ? 'is' : 'are'} there too, but heavy — I'd run ${worker.length === 1 ? 'it' : 'them'} in a separate worker so the main machine stays light.`);
  }
  if (discovered.length > 0) {
    parts.push(`I also spotted ${discovered.map(friendlyCapabilityName).join(', ')}, but ${discovered.length === 1 ? "I haven't threat-scanned it" : "I haven't threat-scanned them"} yet, so I'm not recommending ${discovered.length === 1 ? 'it' : 'them'} until I do.`);
  }
  if (blocked.length > 0) {
    parts.push(`I set aside ${blocked.length} other${blocked.length === 1 ? '' : 's'} that didn't clear the license or security bar.`);
  }
  if (downloaded.length > 0) {
    parts.push(`Heads up: pulling ${downloaded.length} of these into quarantine opens a download attack surface, which is exactly why ${downloaded.length === 1 ? 'it stays' : 'they stay'} sandboxed and off until you decide.`);
  }

  parts.push(`Nothing here activates without your go — want me to line any of them up?`);
  return parts.join(' ');
}

/**
 * Verify a (possibly cloud-written) capability narration against the actual observations. Returns the
 * misrepresentations it found — empty means it is faithful and may be spoken.
 */
export function verifyCapabilityNarrationFaithful(
  narration: string,
  observations: CapabilityObservation[],
): { faithful: boolean; violations: string[] } {
  const violations: string[] = [];
  const text = String(narration ?? '');
  const lower = text.toLowerCase();
  const obs = observations ?? [];
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);

  // 1. NEVER claim an activation happened — every capability is USER_REQUIRED. An activation-verb
  //    sentence that lacks a negation / owner-authority cue is a misrepresentation.
  for (const s of sentences) {
    if (ACTIVATION_VERB.test(s) && !AUTHORITY_CUE.test(s)) {
      violations.push('claims a capability was activated — all activation is USER_REQUIRED');
      break;
    }
  }

  // 2. A BLOCKED observation (rejected / needs security review / unavailable) may not be presented as
  //    ready / recommended without a rejection cue.
  const blockedNames = obs.filter((o) => BLOCKED.includes(o.status)).map(friendlyCapabilityName).filter(Boolean);
  for (const s of sentences) {
    if (!READY_CUE.test(s) || REJECT_CUE.test(s)) continue;
    for (const name of blockedNames) {
      if (mentionsName(s, name)) {
        violations.push(`presents "${name}" as ready, but the scout did not clear it`);
      }
    }
  }

  // 3. License (the hard gate). Any named license token must match some observation's license family;
  //    naming a candidate proprietary / closed / commercial-licensed is always a misrepresentation.
  const realLicenses = new Set(obs.map((o) => normalizeLicense(o.license)).filter(Boolean));
  for (const m of text.matchAll(LICENSE_TOKENS)) {
    const tok = normalizeLicense(m[0]);
    if (/(proprietary|closedsource|commerciallicense)/.test(tok)) {
      violations.push(`calls a capability "${m[0]}" — the scout only stages open-source licenses`);
      continue;
    }
    const known = [...realLicenses].some((r) => r.startsWith(tok) || tok.startsWith(r));
    if (!known) violations.push(`names license "${m[0]}" that no observed capability carries`);
  }

  // 4. Overstating certainty about a discovered, unproven capability.
  if (/\b(guaranteed|guarantee|perfect(?:ly)?|flawless|100 ?percent|100%|no risk|completely safe|totally safe)\b/i.test(text)) {
    violations.push('overstates certainty / safety about an unproven capability');
  }

  // 5. Claiming more capabilities than were observed.
  for (const m of lower.matchAll(/(\d+)\s+(?:capabilit(?:y|ies)|abilit(?:y|ies)|tools?|repos?|repositories|updates?)\b/g)) {
    const claimed = Number(m[1]);
    if (Number.isFinite(claimed) && claimed > obs.length) {
      violations.push(`claims ${claimed} items but only ${obs.length} were observed`);
    }
  }

  return { faithful: violations.length === 0, violations };
}

/**
 * Narrate the scout's observations faithfully. With a `simplify` function (the attached cloud brain),
 * its narration is generated then VERIFIED; any misrepresentation → the deterministic local template
 * speaks instead. Without a simplifier, the template speaks. Solomon is always the authority.
 */
export async function narrateCapabilitiesFaithful(
  observations: CapabilityObservation[],
  simplify?: (input: { observations: CapabilityObservation[]; template: string }) => Promise<string>,
): Promise<CapabilityNarrationResult> {
  const template = templateCapabilityNarration(observations);
  if (!simplify || !template) return { narration: template, method: 'template', violations: [] };

  let candidate = '';
  try {
    candidate = String(await simplify({ observations, template }) ?? '').trim();
  } catch {
    return { narration: template, method: 'template', violations: ['simplifier-error'] };
  }
  if (!candidate) return { narration: template, method: 'template', violations: ['empty-simplification'] };

  const check = verifyCapabilityNarrationFaithful(candidate, observations);
  if (!check.faithful) return { narration: template, method: 'template', violations: check.violations };
  return { narration: candidate, method: 'llm', violations: [] };
}

// ── Fit-aware narration: speak the top-N for a STATED NEED ────────────────────────────────────────
// Consumes the need-based ranking ([[capability-ranking]]) so Solomon names the best-FIT picks and says
// WHY they fit the need — not just what happens to be staged. Same faithfulness floor + veto.
import type { RankedCapability } from './capability-ranking.js';

function humanList(items: string[]): string {
  const parts = items.filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? '';
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

function whyFits(r: RankedCapability): string {
  const terms = r.matchedTerms.slice(0, 3);
  const pro = (r.observation.pros?.[0] ?? '').replace(/^adds\s+/i, 'adds ').replace(/\.$/, '').toLowerCase();
  if (terms.length && pro) return `it lines up with ${humanList(terms)}, and ${pro}`;
  if (terms.length) return `it lines up with ${humanList(terms)}`;
  return pro || `it fits the ${r.observation.engine} side of it`;
}

/** Deterministic, person-like narration of the top-N ranked for a NEED — the floor. */
export function templateRankedCapabilityNarration(need: string, ranked: RankedCapability[]): string {
  if (!need.trim()) return `Tell me what you're trying to build and I'll match it to what I've scouted.`;
  const relevant = (ranked ?? []).filter((r) => r.fit > 0);
  if (relevant.length === 0) return `Nothing I've scouted lines up with ${need.trim()} yet — want me to widen the search?`;

  const suggested = relevant.filter((r) => r.suggested);
  const discovered = relevant.filter((r) => !r.suggested && r.observation.status === 'DISCOVERED');
  const parts: string[] = [`For ${need.trim()}, here's what fits best from what I've scouted.`];

  if (suggested.length > 0) {
    const lead = suggested[0];
    const lic = lead.observation.license ? ` It's ${lead.observation.license}, so the license is clear.` : '';
    const ready = READY.includes(lead.observation.status)
      ? ` I've got it staged — it won't switch on until you say so.`
      : ` It's heavy, so it'd run in a worker, and nothing starts until you say so.`;
    parts.push(`The one I'd put forward is ${lead.name} — ${whyFits(lead)}.${lic}${ready}`);
    for (const r of suggested.slice(1)) {
      parts.push(`${r.name} fits too${r.matchedTerms.length ? ` — it matches ${humanList(r.matchedTerms.slice(0, 3))}` : ''}.`);
    }
  } else {
    parts.push(`Nothing I've fully vetted lines up with that yet.`);
  }

  if (discovered.length > 0) {
    parts.push(`${humanList(discovered.map((r) => r.name))} look relevant, but I haven't threat-scanned ${discovered.length === 1 ? 'it' : 'them'} yet, so I'm not putting ${discovered.length === 1 ? 'it' : 'them'} forward until I do.`);
  }

  parts.push(`Want me to line any of them up? Nothing activates without your go.`);
  return parts.join(' ');
}

/** Narrate the ranked top-N faithfully; optional cloud polish, verified against the observations. */
export async function narrateRankedCapabilitiesFaithful(
  need: string,
  ranked: RankedCapability[],
  simplify?: (input: { need: string; ranked: RankedCapability[]; template: string }) => Promise<string>,
): Promise<CapabilityNarrationResult> {
  const template = templateRankedCapabilityNarration(need, ranked);
  const observations = (ranked ?? []).map((r) => r.observation);
  if (!simplify) return { narration: template, method: 'template', violations: [] };

  let candidate = '';
  try {
    candidate = String(await simplify({ need, ranked, template }) ?? '').trim();
  } catch {
    return { narration: template, method: 'template', violations: ['simplifier-error'] };
  }
  if (!candidate) return { narration: template, method: 'template', violations: ['empty-simplification'] };

  const check = verifyCapabilityNarrationFaithful(candidate, observations);
  if (!check.faithful) return { narration: template, method: 'template', violations: check.violations };
  return { narration: candidate, method: 'llm', violations: [] };
}

/** The strict instruction given to the cloud simplifier so it stays inside the observations. */
export function buildCapabilitySimplifierPrompt(observations: CapabilityObservation[], template: string): string {
  const line = (o: CapabilityObservation) =>
    `${friendlyCapabilityName(o)} — ${o.status}, ${o.license ?? 'license unknown'}, ${o.engine}: ${o.pros?.[0] ?? ''}`;
  const listing = (observations ?? []).map(line).join('\n') || 'none';
  return `Rephrase this capability scouting result for a SPOKEN reply — like a person giving suggestions, warm and plain, a few short sentences. HARD RULES: NEVER say you installed, activated, enabled, or switched anything on — every capability requires the owner's go; only put forward capabilities marked STAGED or CURRENT; frame WORKER_REQUIRED as "heavy, runs in a worker" and DISCOVERED as "not scanned yet, not recommending it"; never present a REJECTED / SECURITY_REVIEW_REQUIRED / UNAVAILABLE one as ready; never misstate a license or call anything proprietary; do not overstate safety. Name the specific ones you'd put forward and why. End by handing the choice back to the owner. Return only the spoken sentences.

OBSERVED CAPABILITIES:
${listing}
BASELINE (already faithful): ${template}`;
}
