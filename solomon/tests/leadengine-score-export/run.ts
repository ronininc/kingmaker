#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — leadengine Stage: score → export, native in Solomon's
// spine. Proves the multiplicative money model (reachability hard gate, A/B/C tiers), the FCRA/TCPA
// compliance gate, and the export (CSV + real multi-sheet OOXML .xlsx) — with the OWASP formula-injection
// neutralization carried over verbatim. Hermetic, no dependencies.
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
  const sc = await import('../../server/src/apps/leadengine/scoring.js') as any;
  const cp = await import('../../server/src/apps/leadengine/compliance.js') as any;
  const ex = await import('../../server/src/apps/leadengine/export.js') as any;
  const { DEFAULT_PACK, score, cheapScore, tierOf, computeReachability, tokenize } = sc;
  const { screenIntendedUse, stampCompliance } = cp;
  const { exportLeadsCsv, exportLeadsXlsx, exportLeads, rowValues, cleanCell } = ex;

  // ── SCORING: reachability is a HARD GATE (multiplicative collapse) ───────────
  const noChannel = new LeadRecord({ businessName: 'Ghost Cafe', osmTags: { amenity: 'cafe' } });
  score(noChannel, DEFAULT_PACK);
  assert.equal(noChannel.moneyScore, 0, 'a lead with no reachable channel collapses to MoneyScore 0');
  assert.equal(noChannel.reachabilityStatus, 'none', 'and is honestly marked unreachable');
  assert.ok(noChannel.flags.includes('no_verified_channel'), 'no_verified_channel flag set');

  // Reachability waterfall: verified email (1.0) > osm phone (0.8) > website (0.35).
  const verified = new LeadRecord({ verifiedEmails: ['owner@acme.com'], website: 'https://acme.com', osmTags: { brand: 'Acme' } });
  const phoneOnly = new LeadRecord({ phone: '+16025550100', phoneValid: true, website: 'https://acme.com', osmTags: { brand: 'Acme' } });
  const siteOnly = new LeadRecord({ website: 'https://acme.com', osmTags: { brand: 'Acme' } });
  score(verified, DEFAULT_PACK); score(phoneOnly, DEFAULT_PACK); score(siteOnly, DEFAULT_PACK);
  assert.equal(verified.reachability, 1.0, 'verified email → reachability 1.0');
  assert.equal(phoneOnly.reachability, 0.8, 'valid phone → 0.8');
  assert.equal(siteOnly.reachability, 0.35, 'website only → 0.35');
  assert.ok(verified.moneyScore > phoneOnly.moneyScore && phoneOnly.moneyScore > siteOnly.moneyScore, 'better reachability → strictly higher MoneyScore (the model multiplies)');

  // observed vs synthesized email: a source-observed inbox reaches (0.45); pattern-only does not upgrade.
  const observed = new LeadRecord({ emails: ['jane@acme.com'], osmTags: {} });
  computeReachability(observed, DEFAULT_PACK);
  assert.equal(observed.reachability, 0.45, 'an observed (non-pattern) email is a real, unproven channel');
  const patternOnly = new LeadRecord({ emails: ['info@acme.com'], patternEmails: ['info@acme.com'] });
  computeReachability(patternOnly, DEFAULT_PACK);
  assert.ok(patternOnly.reachability === 0.0 && patternOnly.flags.includes('email_pattern_unverified'), 'a synthesized-only inbox never counts as a reachable channel');

  // cheapScore uses free data only and rewards an existing channel; score is deterministic.
  const cRec = new LeadRecord({ businessName: 'Coffee Bar', website: 'https://x.com', osmTags: { amenity: 'cafe' } });
  const cs = cheapScore(cRec, { ...DEFAULT_PACK, fit: { keywords: ['coffee'] } }, tokenize('coffee shop'));
  assert.ok(cs > 0 && cRec.fit > 0.2, 'cheapScore reflects fit×trigger with a channel bonus');
  const d1 = new LeadRecord({ phone: '+16025550100', phoneValid: true, website: 'https://x.com', osmTags: { brand: 'B' } });
  const d2 = new LeadRecord({ phone: '+16025550100', phoneValid: true, website: 'https://x.com', osmTags: { brand: 'B' } });
  assert.equal(score(d1, DEFAULT_PACK), score(d2, DEFAULT_PACK), 'scoring is deterministic');

  // tiers.
  assert.equal(tierOf(new LeadRecord({ reachability: 1, trigger: 0.6, abilityToPay: 0.6, moneyScore: 30 })), 'A', 'strong lead → Tier A');
  assert.equal(tierOf(new LeadRecord({ reachability: 0.5, moneyScore: 15 })), 'B', 'mid lead → Tier B');
  assert.equal(tierOf(new LeadRecord({ reachability: 0.2, moneyScore: 3 })), 'C', 'weak lead → Tier C');

  // ── COMPLIANCE ───────────────────────────────────────────────────────────────
  assert.equal(screenIntendedUse('find me marketing leads for my coffee shop').blocked, false, 'a marketing use is allowed');
  const fcra = screenIntendedUse('I need tenant screening and background checks');
  assert.ok(fcra.blocked && /FCRA hard block/.test(fcra.reason), 'an FCRA-regulated use is HARD BLOCKED');
  const stamped = new LeadRecord({ phone: '+16025550100', phoneLineType: 'mobile', reachabilityStatus: 'none' });
  const comp = stampCompliance(stamped);
  assert.ok(comp.marketingUseOnly === true && /MARKETING USE ONLY/.test(comp.disclaimer), 'every lead is stamped marketing-use-only');
  assert.ok(comp.flags.includes('dnc_unscrubbed') && comp.flags.includes('mobile_line') && comp.flags.includes('no_provenance') && comp.flags.includes('contact_unverified'), 'DNC/TCPA/provenance/contact flags stamped honestly');

  // ── EXPORT: CSV + XLSX, both injection-safe ──────────────────────────────────
  const a = new LeadRecord({ businessName: 'Acme', tier: 'A', moneyScore: 30, verifiedEmails: ['x@acme.com'], reachabilityStatus: 'verified_email' });
  const c = new LeadRecord({ businessName: 'Weak Co', tier: 'C', moneyScore: 8, reachabilityStatus: 'none' });
  const evil = new LeadRecord({ businessName: '=HYPERLINK("http://evil","click")', tier: 'C', moneyScore: 5 });

  // rank order + Unknown fallbacks.
  const csv = exportLeadsCsv([c, a, evil]);
  const lines = csv.trim().split('\r\n');
  assert.match(lines[0], /^Rank,MoneyScore,Tier,Business/, 'CSV header');
  assert.ok(lines[1].startsWith('1,30,A,Acme'), 'rows are ranked by MoneyScore (Acme first)');
  assert.ok(csv.includes(',Unknown,'), 'unset fields render as Unknown, never blank-faked');

  // INJECTION: the formula-triggering business name is neutralized with a leading apostrophe.
  assert.ok(csv.includes(`'=HYPERLINK`), 'a formula-injection cell is neutralized in CSV (leading apostrophe)');
  assert.equal(cleanCell('=1+1'), `'=1+1`, 'cleanCell prefixes an apostrophe on a formula trigger');
  assert.equal(cleanCell('@x'), `'@x`, 'and on @');

  // XLSX is a real multi-sheet OOXML package.
  const xlsx = Buffer.from(exportLeadsXlsx([a, c, evil]));
  assert.deepEqual([...xlsx.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'xlsx begins with the ZIP signature');
  for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet4.xml']) {
    assert.ok(xlsx.includes(Buffer.from(part)), `xlsx contains ${part}`);
  }
  assert.ok(xlsx.includes(Buffer.from('Tier A')) && xlsx.includes(Buffer.from('All Leads')), 'the workbook has the All-Leads + tier sheets');
  assert.ok(xlsx.includes(Buffer.from(`'=HYPERLINK`)), 'the formula-injection cell is neutralized in the xlsx too');

  // Disk write of both artifacts.
  const dir = mkdtempSync(join(tmpdir(), 'leadengine-export-'));
  try {
    const { xlsxPath, csvPath } = exportLeads([a, c, evil], dir, 'run123');
    assert.ok(existsSync(xlsxPath) && statSync(xlsxPath).size > 0, 'xlsx written');
    assert.ok(existsSync(csvPath) && statSync(csvPath).size > 0, 'csv written');
    assert.ok(xlsxPath.endsWith('leads-run123.xlsx'), 'artifact named by run id');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // rowValues shape matches the column count.
  assert.equal(rowValues(1, a).length, ex.COLUMNS.length, 'every column has a value');

  console.log('LEADENGINE_SCORE_EXPORT PASS · native multiplicative money model (reachability hard gate, A/B/C tiers), FCRA/TCPA compliance gate, CSV + real multi-sheet .xlsx export with OWASP formula-injection neutralization');
}

main().catch((error) => { console.error(error); process.exit(1); });
