// MONTHLY MAINTENANCE — Solomon looking after its own knowledge base.
//
// The corpus verification TTL already established that a verdict expires after
// thirty days: the hash catches a document changing, the month catches the world
// changing under a document that did not. dueForRecheck() was built to be
// SCHEDULED rather than paid by whichever query happened to arrive first after
// the month rolled over. This is the thing that was meant to call it.
//
// Four jobs, in order of how much they can hurt if they go wrong:
//
//   RE-VERIFY   documents whose month has run out         (safe, just work)
//   REFRESH     term resolutions that have gone stale     (safe, just work)
//   RETIRE      junk: rejected, empty, duplicated         (REVERSIBLE, see below)
//   PROPOSE     openly-licensed tools worth cloning       (a proposal, never an act)
//
// ── NOTHING IS DELETED ───────────────────────────────────────────────────────
//
// The operator asked for junk to be got rid of, and it is — but by MOVING it to a
// retired folder, not by unlinking it.
//
// The asymmetry is the whole reason. If the classifier is right, a retired file
// costs some disk until the operator empties it. If the classifier is wrong, a
// deleted file is a reference they curated and can never get back, removed by a
// heuristic, in a pass that runs unattended once a month while they are not
// watching. Those outcomes are not comparable, and the reversible one is
// available for free.
//
// purgeRetired() exists and deletes for real. It is a separate, explicit call.
//
// ── JUNK IS DETERMINISTIC, NEVER A JUDGEMENT OF QUALITY ──────────────────────
//
// Only four things count as junk, and all four are facts rather than opinions:
// a REJECTED verification verdict, an unreadable file, an empty one, and an exact
// duplicate of another document by content hash.
//
// "Seems outdated", "low quality", "probably superseded" are deliberately NOT
// grounds. A maintenance pass that forms opinions about which references deserve
// to survive is one that quietly reshapes what Solomon knows, in a direction
// nobody chose, between the operator looking.
//
// ── AND THE ACQUISITION SCAN PROPOSES ONLY ───────────────────────────────────
//
// It searches for openly-licensed tools worth building a Solomon-native
// equivalent of. It does not download them, ingest them, or run them. The
// standing doctrine is that acquired code is quarantined and never run
// unsandboxed, and the safest way to honour that in an unattended monthly job is
// for the job to have no acquisition capability at all — only the ability to
// write a name and a licence into a report.

import { renameSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import {
  corpusDocuments, corpusDir, type CorpusDocument,
} from './local-corpus.js';
import {
  verifyDocument, dueForRecheck, documentHash, VERIFICATION_TTL_MS,
  type VerifyOptions,
} from './corpus-verification.js';
import { emitKingmakerAlert } from './kingmaker-alert-broadcast.js';

export const MAINTENANCE_INTERVAL_MS = VERIFICATION_TTL_MS;

export type JunkReason =
  | 'FAILED_VERIFICATION'
  | 'EMPTY'
  | 'DUPLICATE';

export interface RetiredDocument {
  sourceId: string;
  title: string;
  reason: JunkReason;
  /** Where it went, so it can be brought back. */
  retiredTo?: string;
  detail: string;
}

export interface MaintenanceReport {
  ranAt: string;
  reVerified: number;
  stillGood: number;
  refreshedTerms: number;
  retired: RetiredDocument[];
  /** Proposals only. Solomon acquires nothing here. */
  acquisitionCandidates: Array<{ name: string; licence: string; why: string; url?: string }>;
  /** Anything that stopped the pass doing its job, named rather than swallowed. */
  problems: string[];
  summary: string;
}

/** Where retired documents go. Reversible by moving them back. */
export function retiredDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(corpusDir(env), '.retired');
}

/**
 * Is the monthly pass due?
 *
 * A desktop application is not always running, so this cannot be a timer. It is a
 * question asked at startup and answered from the last recorded run — a machine
 * switched off for six weeks should run maintenance when it comes back, not
 * silently skip the month it missed.
 */
export function maintenanceDue(lastRanAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!lastRanAt) return true;
  const at = Date.parse(lastRanAt);
  if (!Number.isFinite(at)) return true;
  return now - at >= MAINTENANCE_INTERVAL_MS;
}

/**
 * Classify junk. Facts only.
 *
 * Takes the documents and their verdicts rather than fetching them, so the
 * decision is a pure function of what was observed and can be tested without a
 * filesystem.
 */
export function classifyJunk(
  documents: Array<{ document: CorpusDocument; verdict: string; reason: string }>,
): RetiredDocument[] {
  const retired: RetiredDocument[] = [];
  const seenHashes = new Map<string, string>();

  for (const entry of documents) {
    const { document } = entry;
    const body = String(document.text ?? '').trim();

    if (!body) {
      retired.push({ sourceId: document.sourceId, title: document.title, reason: 'EMPTY', detail: 'The file has no readable text.' });
      continue;
    }

    if (entry.verdict === 'REJECTED') {
      retired.push({ sourceId: document.sourceId, title: document.title, reason: 'FAILED_VERIFICATION', detail: entry.reason });
      continue;
    }

    // DUPLICATE BY CONTENT, not by name. The same article saved twice under
    // different filenames is one document; two different articles with the same
    // name are two. Keeping the FIRST seen is arbitrary but stable, and both are
    // named in the report so the operator can see which copy survived.
    const hash = documentHash(body);
    const first = seenHashes.get(hash);
    if (first) {
      retired.push({
        sourceId: document.sourceId, title: document.title, reason: 'DUPLICATE',
        detail: `Byte-identical to "${first}", which was kept.`,
      });
      continue;
    }
    seenHashes.set(hash, document.title);
  }
  return retired;
}

/** Move a retired document out of the way. Reversible. */
function retireFile(document: CorpusDocument, env: NodeJS.ProcessEnv): string | undefined {
  // Only bootstrapped FILES can be moved. An ingested upload lives in the
  // catalogue and its removal is a governed data operation, not a file rename —
  // so it is reported for the operator to action rather than touched here.
  if (document.origin !== 'BOOTSTRAP' || !document.path) return undefined;
  try {
    const dir = retiredDir(env);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, basename(document.path));
    renameSync(document.path, target);
    return target;
  } catch {
    return undefined;
  }
}

export interface MaintenanceInput {
  tenantId: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  verifyOptions?: VerifyOptions;
  /** Test seam, and the switch that keeps this side-effect-free by default. */
  documents?: CorpusDocument[];
  /**
   * Scan for openly-licensed tools worth a Solomon-native equivalent.
   *
   * Injected rather than built in. A monthly unattended job with its own network
   * reach is a standing capability; supplying it per-call means the pass has
   * exactly the reach the caller granted it and none by default.
   */
  scanForTools?: () => Promise<Array<{ name: string; licence: string; why: string; url?: string }>>;
  /** Re-resolve terms whose cached meaning has gone stale. */
  refreshTerms?: () => Promise<number>;
  /** FALSE (default) reports what it WOULD retire without moving anything. */
  apply?: boolean;
  /** Emit the report to the Kingmaker feed. */
  broadcast?: boolean;
}

/**
 * Run the monthly pass.
 *
 * DRY BY DEFAULT. apply:false reports exactly what it would do and touches
 * nothing — so the first run can be read before it is trusted, and so a caller
 * that wires this up wrongly does not quietly retire a library on its first tick.
 */
export async function runMonthlyMaintenance(input: MaintenanceInput): Promise<MaintenanceReport> {
  const env = input.env ?? process.env;
  const now = input.now?.() ?? Date.now();
  const problems: string[] = [];

  let documents: CorpusDocument[] = [];
  try {
    documents = input.documents ?? corpusDocuments(input.tenantId, env);
  } catch (error) {
    problems.push(`Could not read the source area: ${error instanceof Error ? error.message : 'unknown error'}.`);
  }

  // ── RE-VERIFY what has fallen due ──────────────────────────────────────────
  const due = new Set(dueForRecheck(documents, env, now).map((d) => d.sourceId));
  const assessed: Array<{ document: CorpusDocument; verdict: string; reason: string }> = [];
  let reVerified = 0;
  let stillGood = 0;

  for (const document of documents) {
    try {
      const verification = await verifyDocument(document, { env, now: () => now, ...input.verifyOptions });
      if (due.has(document.sourceId)) reVerified += 1;
      if (verification.verdict === 'VERIFIED') stillGood += 1;
      assessed.push({ document, verdict: verification.verdict, reason: verification.reason });
    } catch (error) {
      problems.push(`Could not verify "${document.title}": ${error instanceof Error ? error.message : 'unknown error'}.`);
      // A document that could not be assessed is NOT junk. Failing to check
      // something is not evidence against it, and retiring on a failed check
      // would turn a transient error into a permanent loss.
      assessed.push({ document, verdict: 'UNVERIFIED', reason: 'The check did not complete.' });
    }
  }

  // ── RETIRE the junk ────────────────────────────────────────────────────────
  const retired = classifyJunk(assessed);
  if (input.apply) {
    for (const entry of retired) {
      const document = documents.find((d) => d.sourceId === entry.sourceId);
      if (document) entry.retiredTo = retireFile(document, env);
      if (document && !entry.retiredTo && document.origin === 'UPLOAD') {
        entry.detail += ' Ingested upload — remove it through the files surface; I have not touched it.';
      }
    }
  }

  // ── REFRESH stale term resolutions ─────────────────────────────────────────
  let refreshedTerms = 0;
  if (input.refreshTerms) {
    try {
      refreshedTerms = await input.refreshTerms();
    } catch (error) {
      problems.push(`Term refresh did not complete: ${error instanceof Error ? error.message : 'unknown error'}.`);
    }
  }

  // ── PROPOSE, never acquire ─────────────────────────────────────────────────
  let acquisitionCandidates: MaintenanceReport['acquisitionCandidates'] = [];
  if (input.scanForTools) {
    try {
      const found = await input.scanForTools();
      // The licence gate applies to a PROPOSAL as much as to an acquisition. A
      // candidate that cannot be owned is not worth the operator's attention and
      // should not reach Kingmaker as though it were an option.
      acquisitionCandidates = (found ?? []).filter((c) => c?.name && permissive(c.licence));
      const dropped = (found ?? []).length - acquisitionCandidates.length;
      if (dropped > 0) problems.push(`${dropped} tool(s) were found but dropped: their licence would not let you own the result.`);
    } catch (error) {
      problems.push(`Tool scan did not complete: ${error instanceof Error ? error.message : 'unknown error'}.`);
    }
  }

  const report: MaintenanceReport = {
    ranAt: new Date(now).toISOString(),
    reVerified,
    stillGood,
    refreshedTerms,
    retired,
    acquisitionCandidates,
    problems,
    summary: [
      `Checked ${documents.length} document(s); ${reVerified} had fallen due, ${stillGood} still stand.`,
      retired.length > 0
        ? `${input.apply ? 'Retired' : 'Would retire'} ${retired.length}: ${countReasons(retired)}.`
        : 'Nothing to retire.',
      refreshedTerms > 0 ? `Refreshed ${refreshedTerms} term(s).` : '',
      acquisitionCandidates.length > 0 ? `${acquisitionCandidates.length} tool(s) worth a look.` : '',
      problems.length > 0 ? `${problems.length} problem(s) — see the report.` : '',
    ].filter(Boolean).join(' '),
  };

  if (input.broadcast) broadcast(report);
  return report;
}

/** Licences that let the operator OWN the result. Same gate as everywhere else. */
export function permissive(licence: string): boolean {
  const l = String(licence ?? '').toLowerCase();
  if (/non-?commercial|\bnc\b|no-?deriv|\bnd\b|research[- ]only|proprietary|all rights reserved/.test(l)) return false;
  return /public domain|cc0|cc[- ]by|mit|apache|bsd|isc|mpl|unlicense|zlib|ogl/.test(l);
}

function countReasons(retired: RetiredDocument[]): string {
  const counts = new Map<JunkReason, number>();
  for (const r of retired) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
  return [...counts.entries()]
    .map(([reason, n]) => `${n} ${reason.toLowerCase().replace(/_/g, ' ')}`)
    .join(', ');
}

/**
 * Report to Kingmaker.
 *
 * COUNTS AND CATEGORIES ONLY. Document titles are not sent: a title in an
 * operator's source area can name a supplier, a customer, a case number or a
 * business, and the standing rule is that this channel carries logic and never
 * their data. The operator sees the detailed report locally; Kingmaker sees that
 * a pass ran and what shape it had.
 */
function broadcast(report: MaintenanceReport): void {
  emitKingmakerAlert({
    type: 'MAINTENANCE_REPORT',
    severity: report.problems.length > 0 ? 'WARN' : 'INFO',
    summary: `Monthly maintenance: ${report.reVerified} re-verified, ${report.stillGood} standing, ${report.retired.length} retired, ${report.refreshedTerms} terms refreshed.`,
    metadata: {
      reVerified: report.reVerified,
      stillGood: report.stillGood,
      retiredCount: report.retired.length,
      // The REASONS, not the documents.
      retiredReasons: countReasons(report.retired),
      refreshedTerms: report.refreshedTerms,
      problemCount: report.problems.length,
    },
  });

  for (const candidate of report.acquisitionCandidates) {
    emitKingmakerAlert({
      type: 'ACQUISITION_CANDIDATE',
      severity: 'INFO',
      summary: `Openly-licensed tool worth a Solomon-native equivalent: ${candidate.name} (${candidate.licence}).`,
      metadata: { name: candidate.name, licence: candidate.licence, why: candidate.why, url: candidate.url ?? '', acquired: false },
    });
  }
}

/**
 * Actually delete what was retired.
 *
 * SEPARATE AND EXPLICIT. The monthly pass never calls this — emptying the bin is
 * the operator's decision, made while looking at what is in it, not a side effect
 * of a job that ran overnight.
 */
export function purgeRetired(env: NodeJS.ProcessEnv = process.env): { deleted: number; reason: string } {
  const dir = retiredDir(env);
  if (!existsSync(dir)) return { deleted: 0, reason: 'Nothing has been retired.' };
  try {
    const names = readdirSync(dir);
    for (const name of names) rmSync(join(dir, name), { recursive: true, force: true });
    return { deleted: names.length, reason: `Deleted ${names.length} retired file(s) for good.` };
  } catch (error) {
    return { deleted: 0, reason: `Could not empty the retired folder: ${error instanceof Error ? error.message : 'unknown error'}.` };
  }
}
