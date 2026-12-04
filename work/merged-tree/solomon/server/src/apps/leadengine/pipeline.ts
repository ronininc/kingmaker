// NATIVE EXTRACTION — leadengine's pipeline orchestrator, native in Solomon's spine. Ports
// apps/leadengine/backend/app/pipeline/orchestrator.py (run_pipeline). Runs the whole flow end to end:
//
//   0. Compliance HARD BLOCK on intended use (FCRA).
//   1. Resolve the vertical pack; seed ~seedTarget candidates from OSM (free, governed egress).
//   2. Cheap Fit x Trigger on ALL candidates from free data — never enrich a lead not already worth reaching.
//   3. Keep the top enrichTopN.
//   4. Enrich ONLY those (email discover/verify, phone; socials/media via injectable seams).
//   5. Full money-score + compliance stamp.
//   6. Keep the finalLeadCount highest MoneyScores, exported to xlsx + csv.
//
// Real-estate runs (pack universe.source = 'assessor-maricopa') take the RESIDENTIAL motion instead: Assessor
// seed → optional distress join → motivated-seller score (residential-scoring.ts) → export.
//
// Every external dependency is an injectable seam (discovery transport, MX resolver, recon, socials/media),
// so the whole pipeline runs hermetically in a test and through Solomon's governed lanes in production.
import { LeadRecord } from './lead-record.js';
import { resolvePack } from './packs.js';
import { seedUniverse, type JsonFetcher } from './discovery.js';
import { cheapScore, score, tokenize, type Pack } from './scoring.js';
import { screenIntendedUse, stampCompliance } from './compliance.js';
import { discoverEmails, verifyEmails, enrichPhone, enrichSocials, enrichMedia, type EmailRecon, type HostPublicCheck, type MxResolver, type SmtpConfirm, type LineClassifier, type HoleheProbe, type ChannelMediaFetch, type UrlPublicCheck } from './enrichment.js';
import { exportLeads } from './export.js';
import { seedResidentialUniverse, joinDistressCsv } from './residential-seed.js';
import { scoreResidential } from './residential-scoring.js';

export type Progress = (stage: string, pct: number, message: string) => void;

export interface EnrichSeams {
  recon?: EmailRecon;
  isPublicHost?: HostPublicCheck;
  resolveMx?: MxResolver;
  smtpConfirm?: SmtpConfirm;
  classifyLine?: LineClassifier;
  /** Socials/identity probe (holehe subprocess seam). */
  holehe?: HoleheProbe;
  /** Media/activity fetch (yt-dlp subprocess seam). */
  fetchChannelMedia?: ChannelMediaFetch;
  /** SSRF gate for the media channel URL (defaults to the governed host check). */
  isPublicUrl?: UrlPublicCheck;
}

export interface RunPipelineOptions {
  yourBusiness: string;
  target: string;
  area: string;
  runId: string;
  /** When set, xlsx + csv are written here; otherwise the leads are returned in-memory only. */
  outDir?: string;
  industryOverride?: string;
  dealValueDriver?: string;
  enrichTopN?: number;
  finalLeadCount?: number;
  /** Discovery transport (defaults to Solomon's governed fetchPublicJson). */
  fetchJson?: JsonFetcher;
  enrich?: EnrichSeams;
  progress?: Progress;
  /** Residential motion only: an operator-exported county distress list (CSV text: signal, apn|address, source). */
  distressCsv?: string;
  /** Residential motion only: Assessor query endpoint override (defaults to the Maricopa public parcel layer). */
  assessorQueryUrl?: string;
  /** Residential motion only: pin "now" for deterministic tenure in proofs. */
  currentYear?: number;
}

export interface RunResult {
  leads: LeadRecord[];
  coverageNotes: string[];
  industry: string;
  xlsxPath: string | null;
  csvPath: string | null;
  blocked: boolean;
  blockReason: string;
  /**
   * TERMINAL acquisition failure — the seed universe yielded zero candidates (e.g. Nominatim/Overpass
   * outage). Distinct from `blocked` (an FCRA compliance refusal): here nothing was produced, so the
   * caller must NOT treat the empty lead set as a delivered result. The route gate must reject on this.
   */
  acquisitionFailed: boolean;
  acquisitionFailureReason: string;
}

export async function runPipeline(options: RunPipelineOptions): Promise<RunResult> {
  const emit: Progress = (s, p, m) => options.progress?.(s, p, m);
  const enrichTopN = options.enrichTopN ?? 150;
  const finalLeadCount = options.finalLeadCount ?? 100;
  const notes: string[] = [];

  // 0. FCRA hard block — refuse a consumer-report use before doing any work.
  const screen = screenIntendedUse(options.yourBusiness, options.target);
  if (screen.blocked) {
    emit('blocked', 100, screen.reason);
    return { leads: [], coverageNotes: [screen.reason], industry: (options.industryOverride || 'generic'), xlsxPath: null, csvPath: null, blocked: true, blockReason: screen.reason, acquisitionFailed: false, acquisitionFailureReason: '' };
  }

  // 1. Resolve pack + seed the universe.
  const pack: Pack = resolvePack(options.yourBusiness, options.target, options.industryOverride);
  const industry = pack.industry ?? 'generic';
  notes.push(...(pack.limitations ?? []));

  // Residential (real-estate) motion: seed the county Assessor, score with the motivated-seller model.
  // Deliberately NO homeowner OSINT (email/social/media scraping) — public records + direct mail only.
  if (pack.universe?.source === 'assessor-maricopa') {
    return runResidential(options, pack, industry, notes, emit, finalLeadCount);
  }

  emit('seeding', 5, `Seeding the ${industry} universe for ${options.area}…`);

  const seeded = await seedUniverse({
    area: options.area,
    selectors: pack.universe?.osmSelectors,
    seedTarget: pack.universe?.seedTarget,
    fetchJson: options.fetchJson,
  });
  notes.push(...seeded.notes);
  const candidates = seeded.records;
  emit('seeded', 20, `Seeded ${candidates.length} named businesses`);

  if (candidates.length === 0) {
    // TERMINAL acquisition failure — the seed universe (OSM/Nominatim/Overpass) yielded zero candidates.
    // This is NOT a produced lead set: do not export an empty CSV/xlsx and do not report completion, or a
    // paying customer receives a zero-lead deliverable as if it succeeded. Signal it distinctly so the
    // route gate rejects it (separate from the FCRA `blocked` compliance refusal).
    const reason = `Acquisition failed: the ${industry} seed universe for ${options.area} returned no candidates (upstream OSM/Nominatim/Overpass coverage or outage). See coverage notes.`;
    notes.push(reason);
    emit('acquisition_failed', 100, reason);
    return { leads: [], coverageNotes: notes, industry, xlsxPath: null, csvPath: null, blocked: false, blockReason: '', acquisitionFailed: true, acquisitionFailureReason: reason };
  }

  // 2. Cheap Fit x Trigger on ALL (free data only). The deal-value driver is part of the fit signal so it
  //    influences the enrichment shortlist and the final ranking.
  const targetTokens = tokenize(`${options.yourBusiness} ${options.target} ${options.dealValueDriver ?? ''}`);
  const ranked = candidates
    .map((rec) => ({ s: cheapScore(rec, pack, targetTokens), rec }))
    .sort((a, b) => b.s - a.s);
  const top = ranked.slice(0, enrichTopN).map((x) => x.rec);
  emit('scored', 35, `Ranked ${candidates.length} candidates → enriching top ${top.length}`);

  // 3. Enrich ONLY the top-N (each stage stamps provenance; unknowns stay Unknown).
  const seams = options.enrich ?? {};
  const total = top.length;
  for (let i = 0; i < total; i++) {
    const rec = top[i];
    await discoverEmails(rec, { recon: seams.recon, isPublicHost: seams.isPublicHost });
    await verifyEmails(rec, { resolveMx: seams.resolveMx, smtpConfirm: seams.smtpConfirm });
    enrichPhone(rec, { classifyLine: seams.classifyLine });
    await enrichSocials(rec, { holehe: seams.holehe });
    await enrichMedia(rec, { fetchChannelMedia: seams.fetchChannelMedia, isPublicUrl: seams.isPublicUrl });
    if ((i + 1) % 10 === 0 || i + 1 === total) emit('enriching', 35 + Math.floor((45 * (i + 1)) / Math.max(1, total)), `Enriched ${i + 1}/${total}`);
  }

  // 4. Full money-score + compliance stamp.
  for (const rec of top) {
    score(rec, pack);
    stampCompliance(rec);
  }
  emit('compliance', 85, 'Money-scored + compliance-stamped every lead');

  // 5. Keep the highest MoneyScores.
  top.sort((a, b) => b.moneyScore - a.moneyScore);
  const final = top.slice(0, finalLeadCount);

  // 6. Export.
  const written = options.outDir ? exportLeads(final, options.outDir, options.runId) : null;
  const a = final.filter((r) => r.tier === 'A').length;
  const b = final.filter((r) => r.tier === 'B').length;
  emit('done', 100, `Produced ${final.length} ranked leads (Tier A:${a} B:${b})`);

  return { leads: final, coverageNotes: notes, industry, xlsxPath: written?.xlsxPath ?? null, csvPath: written?.csvPath ?? null, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '' };
}

/** Residential wholesale flow: Assessor seed -> optional distress join -> motivated-seller score -> export. */
async function runResidential(options: RunPipelineOptions, pack: Pack, industry: string, notes: string[], emit: Progress, finalLeadCount: number): Promise<RunResult> {
  emit('seeding', 5, `Seeding residential owners from the Maricopa Assessor for ${options.area}…`);
  const seeded = await seedResidentialUniverse({
    area: options.area,
    limit: pack.universe?.seedTarget,
    queryUrl: options.assessorQueryUrl,
    fetchJson: options.fetchJson,
    currentYear: options.currentYear,
  });
  notes.push(...seeded.notes);
  const candidates = seeded.records;
  emit('seeded', 30, `Seeded ${candidates.length} residential owner parcels`);
  if (candidates.length === 0) {
    // Same terminal-failure rule as the business flow: an empty Assessor seed is never exported as a
    // done-but-empty deliverable (that would burn the customer's paid credit for zero parcels).
    const reason = `Acquisition failed: no residential parcels found for ${options.area} — see coverage notes.`;
    notes.push(reason);
    emit('acquisition_failed', 100, reason);
    return { leads: [], coverageNotes: notes, industry, xlsxPath: null, csvPath: null, blocked: false, blockReason: '', acquisitionFailed: true, acquisitionFailureReason: reason };
  }

  if (options.distressCsv) {
    emit('distress', 45, 'Joining exported county distress list…');
    joinDistressCsv(candidates, options.distressCsv, notes);
  }

  // Score every parcel with the motivated-seller model + compliance stamp (no homeowner enrichment).
  for (const rec of candidates) {
    scoreResidential(rec);
    stampCompliance(rec);
  }
  emit('compliance', 85, 'Money-scored + compliance-stamped every parcel');

  candidates.sort((a, b) => b.moneyScore - a.moneyScore);
  const final = candidates.slice(0, finalLeadCount);
  const written = options.outDir ? exportLeads(final, options.outDir, options.runId) : null;
  const a = final.filter((r) => r.tier === 'A').length;
  const b = final.filter((r) => r.tier === 'B').length;
  emit('done', 100, `Produced ${final.length} ranked residential leads (Tier A:${a} B:${b})`);
  return { leads: final, coverageNotes: notes, industry, xlsxPath: written?.xlsxPath ?? null, csvPath: written?.csvPath ?? null, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '' };
}
