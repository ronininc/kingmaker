// NATIVE EXTRACTION — leadengine's compliance gate, native in Solomon's spine. Ports
// apps/leadengine/backend/app/compliance/gate.py. Two jobs:
//   1. screenIntendedUse() — a HARD BLOCK at run start. This data is MARKETING-USE-ONLY; if the operator's
//      description implies an FCRA-regulated use (credit, employment, insurance, tenant screening), the run
//      is refused. Solomon never produces a consumer report.
//   2. stampCompliance() — every lead is stamped before export: provenance presence, DNC scrub status,
//      phone line-type, TCPA quiet-hours + consent, CAN-SPAM, and the marketing-use flag.
import { LeadRecord } from './lead-record.js';

export const FCRA_PROHIBITED_USES = [
  'credit decisions',
  'employment / hiring screening',
  'insurance underwriting',
  'tenant / rental screening',
  'any consumer-report use',
];

const FCRA_KEYWORDS = [
  'credit report', 'credit check', 'credit score', 'credit decision', 'creditworth', 'fico',
  'underwrit', 'insurance underwrit',
  'employment screen', 'employment background', 'pre-employment', 'pre employment', 'hiring screen',
  'background check', 'background-check', 'background screen',
  'tenant screen', 'rental screen', 'renter screen', 'applicant screen', 'landlord screen',
  'evict', 'eviction',
  'skip trace', 'skip-trace', 'skiptrace',
  'consumer report', 'collections',
];

export const MARKETING_DISCLAIMER =
  'MARKETING USE ONLY. This is not a consumer report and may not be used for credit, employment, ' +
  'insurance, tenant screening, or any other FCRA-regulated purpose.';

/** Return { blocked, reason }. blocked => the orchestrator refuses the run. */
export function screenIntendedUse(...texts: Array<string | null | undefined>): { blocked: boolean; reason: string } {
  const blob = texts.filter(Boolean).join(' ').toLowerCase();
  if (FCRA_KEYWORDS.some((kw) => blob.includes(kw))) {
    return {
      blocked: true,
      reason:
        'FCRA hard block: Ronin Lead Engine produces marketing leads only and cannot be used for ' +
        'credit, employment, insurance, or tenant-screening decisions. Adjust your request to a ' +
        'marketing/sales outreach use case.',
    };
  }
  return { blocked: false, reason: '' };
}

export interface ComplianceStamp {
  marketingUseOnly: true;
  disclaimer: string;
  fcraProhibitedUses: string[];
  dncStatus: string;
  phoneLineType: string;
  quietHours: string;
  provenanceCount: number;
  flags: string[];
  notes: string[];
  stampedAt: string;
}

/** Stamp a lead's compliance posture before export. Sets rec.compliance and returns it. */
export function stampCompliance(rec: LeadRecord): ComplianceStamp {
  const flags: string[] = [];
  const notes: string[] = [];

  // DNC: no DNC feed is wired — be honest and require a scrub before dialing.
  flags.push('dnc_unscrubbed');
  notes.push('DNC not scrubbed (no DNC feed configured) — run a DNC scrub before any call/SMS.');

  // TCPA
  notes.push('TCPA quiet hours: no calls/SMS 8:00pm–8:00am in the recipient\'s local time (enforce at send).');
  if (rec.phoneLineType === 'mobile') {
    flags.push('mobile_line');
    notes.push('Mobile line: no autodialer or SMS without prior express written consent (TCPA).');
  } else if (rec.phoneLineType === 'Unknown' && rec.phone) {
    notes.push('Phone line-type unknown — verify before autodialing.');
  }

  // CAN-SPAM
  notes.push('CAN-SPAM: marketing email must carry a valid physical postal address and a working opt-out.');

  // Provenance / honesty
  if (!rec.provenance.length) flags.push('no_provenance');
  if (['none', 'unverified_email', 'unverified_phone'].includes(rec.reachabilityStatus)) flags.push('contact_unverified');

  const comp: ComplianceStamp = {
    marketingUseOnly: true,
    disclaimer: MARKETING_DISCLAIMER,
    fcraProhibitedUses: FCRA_PROHIBITED_USES,
    dncStatus: 'unscrubbed',
    phoneLineType: rec.phoneLineType,
    quietHours: '8pm-8am local (do-not-contact)',
    provenanceCount: rec.provenance.length,
    flags,
    notes,
    stampedAt: new Date().toISOString(),
  };
  rec.compliance = comp as unknown as Record<string, unknown>;
  return comp;
}
