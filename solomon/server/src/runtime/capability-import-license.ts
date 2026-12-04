// ── Capability import — runtime licence enforcement ───────────────────────────
// The build order's hard rule, enforced in code, not just docs:
//   • Apache-2.0 / MIT (permissive) → direct import, pinned by SHA256.
//   • AGPL / GPL (copyleft)         → NEVER imported; subprocess-only or clean-room
//                                     reverse-engineer.
//   • LGPL / MPL (weak-copyleft)    → NOT imported; subprocess-only or reverse-engineer.
//   • Unknown / no licence          → treated as proprietary; reverse-engineer only.
//
// `enforceCapabilityImport` is the runtime gate: a non-permissive import throws
// `CapabilityImportRefused`, and a permissive import that is not pinned by a SHA256
// content address throws too. Licence class comes from `candidateLicenceClass` (SPDX →
// class), the same classifier the trial admission uses, so there is one source of truth.

import { candidateLicenceClass, type CandidateLicenceClass } from './github-capability-contracts.js';
import { classifyCodeLicence } from './code-licence-gate.js';

/** What the loop may do with a candidate given its licence. */
export type ImportDisposition = 'IMPORT' | 'REVERSE_ENGINEER';

export interface ImportDecision {
  readonly disposition: ImportDisposition;
  /** True only for permissive licences — the sole class that may be imported. */
  readonly mayImport: boolean;
  readonly licenceClass: CandidateLicenceClass;
  readonly spdx: string | null;
  /** Permissive imports must be pinned by a SHA256 content address. */
  readonly requiresPinBySha256: boolean;
  readonly reason: string;
}

const SHA256_HEX = /^(?:sha256:)?[0-9a-f]{64}$/i;

/** Bare lower-case 64-hex form of a SHA256 pin (empty when not a real digest). */
export function normaliseSha256Pin(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(value) ? value : '';
}

/** Pure licence disposition. Never throws — use `enforceCapabilityImport` to gate. */
export function decideCapabilityImport(spdx: string | null | undefined): ImportDecision {
  const licenceClass = candidateLicenceClass(spdx);
  const spdxValue = spdx == null ? null : String(spdx).trim() || null;
  switch (licenceClass) {
    case 'permissive':
      return {
        disposition: 'IMPORT',
        mayImport: true,
        licenceClass,
        spdx: spdxValue,
        requiresPinBySha256: true,
        reason: `permissive licence (${spdxValue ?? 'MIT/Apache-class'}) — direct import permitted, pin by SHA256`,
      };
    case 'copyleft':
      return {
        disposition: 'REVERSE_ENGINEER',
        mayImport: false,
        licenceClass,
        spdx: spdxValue,
        requiresPinBySha256: false,
        reason: `copyleft licence (${spdxValue ?? 'AGPL/GPL-class'}) is never imported — subprocess-only or clean-room reverse-engineer`,
      };
    case 'weak-copyleft':
      return {
        disposition: 'REVERSE_ENGINEER',
        mayImport: false,
        licenceClass,
        spdx: spdxValue,
        requiresPinBySha256: false,
        reason: `weak-copyleft licence (${spdxValue ?? 'LGPL/MPL-class'}) is not imported — subprocess-only or reverse-engineer`,
      };
    case 'unknown':
    default:
      return {
        disposition: 'REVERSE_ENGINEER',
        mayImport: false,
        licenceClass: 'unknown',
        spdx: spdxValue,
        requiresPinBySha256: false,
        reason: `unknown / no licence (${spdxValue ?? 'none'}) treated as proprietary — reverse-engineer only, never import`,
      };
  }
}

export type ImportRefusalCode =
  | 'LICENCE_NOT_IMPORTABLE'
  | 'IMPORT_NOT_PINNED'
  | 'IMPORT_PIN_UNVERIFIED'
  | 'IMPORT_NOTICE_UNMET';

export class CapabilityImportRefused extends Error {
  override readonly name = 'CapabilityImportRefused';
  readonly code: ImportRefusalCode;
  readonly decision: ImportDecision;
  constructor(code: ImportRefusalCode, decision: ImportDecision, message: string) {
    super(message);
    this.code = code;
    this.decision = decision;
  }
}

/** Where an observed digest came from. Only a digest DERIVED from the bytes themselves
 *  counts: the trusted fetch path (capability-scout computes it over the downloaded
 *  archive) or a trial receipt (which recorded that same archive digest). A bare caller
 *  string is not provenance (C4 follow-up). */
export type ImportObservationSource = 'trial-receipt' | 'trusted-fetch';

/** The digest observed from trusted bytes, tagged with its provenance and the artifact it
 *  was computed over. For a trial receipt, `receiptId` names the receipt whose archive
 *  digest this is — the vault/route layer (which has the audit ledger) validates that the
 *  receipt exists and its archive digest matches; this module enforces the shape + the
 *  pin==observed equality so a hash-shaped value with no named source can no longer pass. */
export interface ImportObservation {
  readonly sha256: string;
  readonly source: ImportObservationSource;
  /** The artifact the digest identifies (e.g. `owner/repo@<commit>` or the archive URL). */
  readonly artifact: string;
  /** Required when source is 'trial-receipt': the receipt whose archive digest this is. */
  readonly receiptId?: string | null;
}

export interface CapabilityImportInput {
  readonly spdx: string | null | undefined;
  /** SHA256 content address of the artifact being imported (optionally `sha256:`-prefixed). */
  readonly pinnedSha256?: string | null;
  /** The digest OBSERVED from trusted bytes (trusted fetch / trial receipt), with its
   *  provenance. A permissive import requires it to be present, properly sourced, and equal
   *  to pinnedSha256 — so the pin binds to real, named bytes, not any hash-shaped value
   *  (pin-by-bytes, C4). */
  readonly observed?: ImportObservation | null;
  /** The captured licence text, needed to discharge a notice-bearing permissive licence's
   *  obligation (threaded to code-licence-gate). */
  readonly licenceText?: string | null;
  /** The captured upstream NOTICE text (Apache-class PERMISSIVE_NOTICE_FILE licences). */
  readonly noticeText?: string | null;
  /** Assert upstream ships NO NOTICE file (only then may a NOTICE-file licence import with
   *  no noticeText). Must be a deliberate, recorded claim — never a silent default. */
  readonly upstreamHasNoNotice?: boolean | null;
  readonly copyrightHolder?: string | null;
  readonly sourceUrl?: string | null;
  /** Human name for the artifact, used only in the licence-gate verdict messages. */
  readonly name?: string | null;
}

const TRUSTED_OBSERVATION_SOURCES: ReadonlySet<ImportObservationSource> = new Set(['trial-receipt', 'trusted-fetch']);

/**
 * Runtime import gate. Returns the decision when import is permitted AND (for a permissive
 * licence) pinned by a SHA256 that MATCHES the observed bytes AND the licence/NOTICE
 * obligation is dischargeable (a bundlable verdict from the code-licence gate); otherwise
 * throws `CapabilityImportRefused`. This is the "AGPL import = refused at runtime" boundary
 * — a copyleft / weak-copyleft / unknown candidate never imports — now also closing the
 * hash-shaped-pin (C4) and missing-notice (C3) gaps.
 */
export function enforceCapabilityImport(input: CapabilityImportInput): ImportDecision {
  const decision = decideCapabilityImport(input.spdx);
  if (!decision.mayImport) {
    throw new CapabilityImportRefused('LICENCE_NOT_IMPORTABLE', decision,
      `capability import refused: ${decision.reason}`);
  }
  if (decision.requiresPinBySha256) {
    const pin = normaliseSha256Pin(input.pinnedSha256);
    if (pin === '') {
      throw new CapabilityImportRefused('IMPORT_NOT_PINNED', decision,
        `capability import refused: permissive import must be pinned by a SHA256 content address (got '${String(input.pinnedSha256 ?? 'none')}')`);
    }
    // Pin-by-BYTES: the pin must equal a digest OBSERVED from trusted bytes AND tagged with
    // its provenance — the trusted fetch path or a trial receipt that identifies the
    // artifact. A bare matching hash with no named source is not proof of bytes (C4).
    const observation = input.observed ?? null;
    const observedDigest = normaliseSha256Pin(observation?.sha256);
    const sourceOk = observation != null && TRUSTED_OBSERVATION_SOURCES.has(observation.source);
    const artifactOk = String(observation?.artifact ?? '').trim() !== '';
    const receiptOk = observation?.source !== 'trial-receipt' || String(observation?.receiptId ?? '').trim() !== '';
    if (!sourceOk || !artifactOk || !receiptOk || observedDigest === '' || observedDigest !== pin) {
      const why = !sourceOk ? 'no trusted observation source (trial-receipt/trusted-fetch)'
        : !artifactOk ? 'observation does not identify the artifact'
        : !receiptOk ? 'a trial-receipt observation must name its receiptId'
        : observedDigest === '' ? 'observed digest is not a SHA256'
        : `observed digest != pin (pin '${pin}', observed '${observedDigest}')`;
      throw new CapabilityImportRefused('IMPORT_PIN_UNVERIFIED', decision,
        `capability import refused: the pin must equal a digest observed from trusted bytes with provenance — ${why}`);
    }
    // Licence/NOTICE obligation must be dischargeable before a permissive artifact may be
    // bundled — the code-licence gate marks a notice-bearing licence non-bundlable when its
    // text was never captured (C3 round 2).
    const verdict = classifyCodeLicence({
      id: decision.spdx ?? 'capability-import',
      name: String(input.name ?? decision.spdx ?? 'imported capability'),
      licence: String(input.spdx ?? ''),
      licenceText: input.licenceText ?? undefined,
      copyrightHolder: input.copyrightHolder ?? undefined,
      sourceUrl: input.sourceUrl ?? undefined,
    });
    if (!verdict.bundlable) {
      throw new CapabilityImportRefused('IMPORT_NOTICE_UNMET', decision,
        `capability import refused: licence/NOTICE obligation not dischargeable — ${verdict.problem ?? verdict.obligation}`);
    }
    // A NOTICE-file licence (Apache-class) additionally requires the upstream NOTICE file to
    // be reproduced; a bare licence text does not discharge it. Require the captured NOTICE
    // text, or an explicit recorded claim that upstream ships none (C3 follow-up).
    if (verdict.class === 'PERMISSIVE_NOTICE_FILE'
      && String(input.noticeText ?? '').trim() === '' && input.upstreamHasNoNotice !== true) {
      throw new CapabilityImportRefused('IMPORT_NOTICE_UNMET', decision,
        `capability import refused: ${decision.spdx ?? 'this licence'} requires the upstream NOTICE file to be reproduced — capture it (noticeText) or record that upstream ships none (upstreamHasNoNotice)`);
    }
  }
  return decision;
}
