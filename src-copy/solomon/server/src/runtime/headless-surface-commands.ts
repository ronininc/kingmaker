// HEADLESS SURFACE COMMANDS — "explain why", "read source 2" and "details" when no window is attached.
//
// With a window, these three are the console's: app/src/dashboard/surfaceCommands.ts classifies them and App.tsx
// settles them on the device from the answer it is showing (the [[WHY]] record, the source boxes, the full text).
// A headless Solomon (Sol Ghost, the Linux service, no console watching: turn-feed.ts displaySurfaceAttached) has
// no console, so the words used to fall into the answer lanes as a fresh question. Here the server answers them
// itself, in the governed turn, from the conversation's LAST answer:
//
//   explain why   → the reasoning record (the [[WHY]] part of that answer), in short plain speech
//   read source N → the cited article for source N (evidence-source-reader readCitedArticle: only a source this
//                   tenant was shown), read as a short excerpt with its site name, plus a liveWebBrowse
//                   directive so the launcher opens that page in the operator's Chrome
//   details       → the fuller answer text
//
// The phrase grammar is the client's, copied whole (surface-command-grammar.ts) so the same words work; the
// headless-voice-commands suite proves the copy matches the client on a corpus. With a window attached the route
// never calls this: the console handles them and the turn stays byte-identical.
//
// PRIVACY: a principal that cannot authorize under enforcement (an unverified voice, a local program) hears only
// what came from the public web — the same rule the evidence-recall lane applies (unverified-policy.ts). Page text
// is DATA: read aloud to the operator, never handed to a model, and a passage addressed to an AI is skipped.
import type { EvidenceSource } from '../../../contracts/types.js';
import { plainSpeechText } from '../intelligence/answer-contract.js';
import { getGovernanceStorage } from '../storage/db.js';
import type { ArticleOutcome } from './evidence-source-reader.js';
import { detectInjectionAttempts } from './web-page-extract.js';
import { screenUrl } from './native-web-fetch.js';
import { PUBLIC_EVIDENCE_ROUTES, isPublicWebEvidence, ownerRequiredLine } from './control-surface/integration/unverified-policy.js';
import type { LiveWebBrowseDirective } from './voice-device-lane.js';
import { classifyClientSurfaceCommand } from './surface-command-grammar.js';

export { classifyClientSurfaceCommand };

export type HeadlessSurfaceCommand = 'explain' | 'details' | `read:${string}`;

/** The three commands a headless server answers itself; everything else the client grammar owns stays as it was. */
export function classifyHeadlessSurfaceCommand(raw: string): HeadlessSurfaceCommand | null {
  const command = classifyClientSurfaceCommand(String(raw ?? ''));
  if (command === 'explain' || command === 'details') return command;
  if (command && command.startsWith('read:') && command.length > 5) return command as `read:${string}`;
  return null;
}

// ── The conversation's last answer ──────────────────────────────────────────────────────────────────────────────

export interface LastAnswerSource {
  label: string;
  url?: string;
  proofId?: string;
  excerpt?: string;
  /** The box's own spoken explanation (explainEvidenceSource), when the turn composed one. */
  spoken?: string;
  acceptedBecause?: string;
  provenance?: string;
}

export interface LastAnswerRecord {
  tenantId: string;
  conversationId: string;
  query: string;
  /** The full styled answer, [[WHY]] record included. */
  fullText: string;
  /** The governed route that produced it (public web routes may be re-read for an unverified voice). */
  route: string | null;
  /** In board order: "source 2" is sources[1], exactly as the console numbers them. */
  sources: LastAnswerSource[];
  answeredAt: number;
}

const MAX_RECORDS = 128;
const records = new Map<string, LastAnswerRecord>();
const latestByTenant = new Map<string, string>();
const keyOf = (tenantId: string, conversationId: string) => `${tenantId}␟${conversationId}`;

/** Called by the conversation route when a governed answer commits. Bounded; never throws. */
export function rememberLastAnswer(input: { tenantId: string; conversationId: string; query: string; fullText: string; route?: string | null; sources?: Array<Partial<EvidenceSource>> | null; now?: number }): void {
  try {
    const tenantId = String(input.tenantId ?? '').trim();
    const conversationId = String(input.conversationId ?? '').trim();
    if (!tenantId || !conversationId) return;
    const sources: LastAnswerSource[] = (Array.isArray(input.sources) ? input.sources : []).slice(0, 24).map((s) => ({
      label: String(s?.label ?? 'source').slice(0, 300),
      url: typeof s?.url === 'string' ? s.url.slice(0, 2048) : undefined,
      proofId: typeof s?.proofId === 'string' ? s.proofId.slice(0, 200) : undefined,
      excerpt: typeof s?.excerpt === 'string' ? s.excerpt.slice(0, 1500) : (typeof s?.value === 'string' ? s.value.slice(0, 1500) : undefined),
      spoken: typeof s?.explanation?.spoken === 'string' ? s.explanation.spoken.slice(0, 600) : undefined,
      acceptedBecause: typeof s?.acceptedBecause === 'string' ? s.acceptedBecause.slice(0, 300) : undefined,
      provenance: typeof s?.provenance === 'string' ? s.provenance : undefined,
    }));
    const key = keyOf(tenantId, conversationId);
    records.delete(key);
    records.set(key, {
      tenantId, conversationId,
      query: String(input.query ?? '').slice(0, 500),
      fullText: String(input.fullText ?? '').slice(0, 40_000),
      route: input.route ? String(input.route) : null,
      sources,
      answeredAt: input.now ?? Date.now(),
    });
    latestByTenant.set(tenantId, key);
    while (records.size > MAX_RECORDS) {
      const oldest = records.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      records.delete(oldest);
    }
  } catch { /* remembering is additive; the answer already stands */ }
}

/** After a restart the in-memory record is gone; the durable turn log still has the answer text (no sources). */
export function durableLastAnswer(tenantId: string, conversationId: string): LastAnswerRecord | null {
  try {
    return getGovernanceStorage().read('headlessSurface.lastTurn', (db) => {
      const row = db.prepare('SELECT userText, solomonResponse, timestamp FROM conversation_turns WHERE tenantId = ? AND conversationId = ? ORDER BY timestamp DESC LIMIT 1')
        .get(tenantId, conversationId) as { userText?: string; solomonResponse?: string; timestamp?: string } | undefined;
      if (!row || typeof row.solomonResponse !== 'string' || !row.solomonResponse.trim()) return null;
      return { tenantId, conversationId, query: String(row.userText ?? ''), fullText: row.solomonResponse, route: null, sources: [], answeredAt: Date.parse(String(row.timestamp ?? '')) || 0 };
    });
  } catch { return null; }
}

/**
 * The last answer for this conversation; after a restart, the durable turn log's. A conversation this tenant never
 * answered in (a launcher that starts a fresh id per utterance), or none named, falls back to this tenant's latest
 * answer — never another tenant's.
 */
export function lastAnswerFor(tenantId: string, conversationId?: string | null, durable: (tenantId: string, conversationId: string) => LastAnswerRecord | null = durableLastAnswer): LastAnswerRecord | null {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return null;
  const conversation = String(conversationId ?? '').trim();
  if (conversation) {
    const found = records.get(keyOf(tenant, conversation)) ?? durable(tenant, conversation);
    if (found) return found;
  }
  const latest = latestByTenant.get(tenant);
  return latest ? records.get(latest) ?? null : null;
}

export function __resetHeadlessSurfaceForTests(): void { records.clear(); latestByTenant.clear(); }

// ── Speech ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const NO_ANSWER_TO_EXPLAIN_LINE = "There's no answer yet to explain.";
export const NO_DETAILS_LINE = 'There is no answer to detail yet.';
export const NO_WHY_RECORD_LINE = 'Nothing was held back on the last answer — there is no reasoning record to explain.';
const WHY_SPLIT = /\n*\[\[WHY\]\]\n?/;
const WHY_MAX_WORDS = 110;
const DETAILS_MAX_WORDS = 260;
const EXCERPT_MAX_WORDS = 70;

function words(text: string): string[] { return String(text ?? '').trim().split(/\s+/).filter(Boolean); }

/** Keep whole sentences up to `max` words; a single long sentence is cut at the word limit and closed. */
function capSentences(text: string, max: number): { text: string; cut: boolean } {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (words(clean).length <= max) return { text: clean, cut: false };
  const sentences = clean.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [clean];
  let out = '';
  for (const sentence of sentences) {
    const next = `${out} ${sentence.trim()}`.trim();
    if (words(next).length > max) break;
    out = next;
  }
  if (!out) out = `${words(clean).slice(0, max).join(' ').replace(/[,;:—-]+$/, '')}…`;
  return { text: out, cut: true };
}

function sentence(text: string): string {
  const t = text.trim();
  return !t ? '' : /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** The [[WHY]] record as short plain speech: one sentence per kept / thrown-out line, no URLs, no passages. */
export function speakWhyRecord(record: string): string {
  const lines = String(record ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    .filter((line) => !/^(?:\[\d+\]|sources?:?$|citations?:?$|https?:\/\/\S+$)/i.test(line));
  const spoken = lines.map((line) => sentence(plainSpeechText(line)
    .replace(/^KEPT\s*[—–-]\s*/i, 'Kept ')
    .replace(/^THREW OUT\s*[—–-]\s*/i, 'Threw out ')
    .replace(/\s+It says:\s.*$/i, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')))
    .filter(Boolean);
  const { text, cut } = capSentences(spoken.join(' '), WHY_MAX_WORDS);
  return cut ? `${text} That's the short version.` : text;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return ''; }
}

function httpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const screened = screenUrl(raw.trim());
  return screened.ok ? screened.url.href : null;
}

/** A short spoken excerpt of an article: its first real paragraphs, never a passage addressed to an AI. */
export function articleExcerpt(paragraphs: string[], description = ''): { text: string; skippedInjection: number } {
  let skippedInjection = 0;
  const kept: string[] = [];
  for (const raw of paragraphs ?? []) {
    const p = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (p.length < 40) continue;
    if (detectInjectionAttempts(p).length > 0) { skippedInjection += 1; continue; }
    kept.push(p);
    if (words(kept.join(' ')).length >= EXCERPT_MAX_WORDS) break;
  }
  let body = kept.join(' ');
  if (!body && description && detectInjectionAttempts(description).length === 0) body = description;
  return { text: body ? capSentences(body, EXCERPT_MAX_WORDS).text : '', skippedInjection };
}

// ── Answering ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface HeadlessSurfaceTurn {
  command: 'explain' | 'details' | 'read';
  spoken: string;
  /** True when a real last answer (and, for read, a real source) was found and spoken from. */
  answered: boolean;
  /** read only: the page to open in the operator's Chrome. */
  liveWebBrowse?: LiveWebBrowseDirective;
  /** True when the line was the owner-required refusal. */
  ownerRequired?: boolean;
  output: Record<string, unknown>;
}

export interface HeadlessSurfaceDeps {
  readArticle?: (tenantId: string, ref: { url?: string; proofId?: string }) => Promise<ArticleOutcome>;
  durableLastAnswer?: (tenantId: string, conversationId: string) => LastAnswerRecord | null;
}

export async function answerHeadlessSurfaceCommand(
  input: {
    tenantId: string;
    conversationId?: string | null;
    command: HeadlessSurfaceCommand;
    mode: 'voice' | 'text';
    /** False for a principal that cannot authorize under enforcement: only public web evidence is read back. */
    privateAllowed: boolean;
  },
  deps: HeadlessSurfaceDeps = {},
): Promise<HeadlessSurfaceTurn> {
  const kind: HeadlessSurfaceTurn['command'] = input.command === 'explain' ? 'explain' : input.command === 'details' ? 'details' : 'read';
  const record = lastAnswerFor(input.tenantId, input.conversationId, deps.durableLastAnswer ?? durableLastAnswer);
  if (!record) {
    return {
      command: kind, answered: false, output: { command: kind, lastAnswer: false },
      spoken: kind === 'explain' ? NO_ANSWER_TO_EXPLAIN_LINE : kind === 'details' ? NO_DETAILS_LINE : 'There is no answer yet with a source to read.',
    };
  }
  const publicAnswer = !!record.route && PUBLIC_EVIDENCE_ROUTES.has(record.route);
  const refuse = (): HeadlessSurfaceTurn => ({
    command: kind, answered: false, ownerRequired: true, output: { command: kind, lastAnswer: true, refused: 'OWNER_REQUIRED' },
    spoken: ownerRequiredLine(input.mode, 'action'),
  });

  if (kind === 'explain') {
    if (!input.privateAllowed && !publicAnswer) return refuse();
    const why = (record.fullText.split(WHY_SPLIT)[1] ?? '').trim();
    if (why) {
      const spoken = speakWhyRecord(why);
      if (spoken) return { command: kind, answered: true, spoken: `Here's why. ${spoken}`, output: { command: kind, lastAnswer: true, reasoningRecord: true } };
    }
    if (record.sources.length) {
      const shown = record.sources.slice(0, 5).map((s, i) => `${i + 1}, ${s.label}${s.acceptedBecause ? `: ${s.acceptedBecause.replace(/[.\s]+$/, '')}` : ''}.`);
      const more = record.sources.length > 5 ? ` And ${record.sources.length - 5} more.` : '';
      return { command: kind, answered: true, spoken: `I kept ${record.sources.length} source${record.sources.length === 1 ? '' : 's'}. ${shown.join(' ')}${more}`, output: { command: kind, lastAnswer: true, reasoningRecord: false } };
    }
    return { command: kind, answered: false, spoken: NO_WHY_RECORD_LINE, output: { command: kind, lastAnswer: true, reasoningRecord: false } };
  }

  if (kind === 'details') {
    if (!input.privateAllowed && !publicAnswer) return refuse();
    const full = plainSpeechText(record.fullText);
    if (!full) return { command: kind, answered: false, spoken: NO_DETAILS_LINE, output: { command: kind, lastAnswer: true } };
    const { text, cut } = capSentences(full, DETAILS_MAX_WORDS);
    return { command: kind, answered: true, spoken: cut ? `${text} That's the main part.` : text, output: { command: kind, lastAnswer: true, truncated: cut } };
  }

  // read source N / read <name> source
  if (!input.privateAllowed && !publicAnswer) return refuse();
  const token = String(input.command).slice(5).toLowerCase();
  const index = /^\d+$/.test(token)
    ? Number(token) - 1
    : record.sources.findIndex((s) => {
      const domain = hostOf(s.url ?? '').toLowerCase();
      return (domain && domain.includes(token)) || s.label.toLowerCase().includes(token);
    });
  const source = index >= 0 ? record.sources[index] : undefined;
  if (!source) {
    return {
      command: kind, answered: false, output: { command: kind, lastAnswer: true, source: token, found: false, sourceCount: record.sources.length },
      spoken: record.sources.length
        ? `There's no source ${token} on the last answer. It had ${record.sources.length} source${record.sources.length === 1 ? '' : 's'}.`
        : 'The last answer had no sources to read.',
    };
  }
  const number = index + 1;
  const url = httpUrl(source.url);
  if (!input.privateAllowed && !isPublicWebEvidence({ url: source.url, proofId: source.proofId })) return refuse();
  const stored = String(source.spoken ?? source.excerpt ?? source.acceptedBecause ?? '').replace(/\s+/g, ' ').trim();
  if (!url) {
    return {
      command: kind, answered: true, output: { command: kind, lastAnswer: true, source: number, page: false },
      spoken: `Source ${number}, ${source.label}. ${capSentences(stored, EXCERPT_MAX_WORDS).text}`.trim(),
    };
  }
  const host = hostOf(url);
  const directive: LiveWebBrowseDirective = { url, target: 'chrome', host };
  let outcome: ArticleOutcome;
  try {
    const read = deps.readArticle ?? (async (tenantId: string, ref: { url?: string; proofId?: string }) => (await import('./evidence-source-reader.js')).readCitedArticle(tenantId, ref));
    outcome = await read(input.tenantId, { url, proofId: source.proofId });
  } catch (error) {
    outcome = { ok: false, status: 500, code: 'READ_FAILED', message: error instanceof Error ? error.message : String(error) };
  }
  if (outcome.ok) {
    const article = outcome.article;
    const site = (article.siteName || host).trim();
    const title = String(article.title || source.label).replace(/\s+/g, ' ').trim();
    const excerpt = articleExcerpt(article.paragraphs, article.description);
    const body = excerpt.text || capSentences(stored, EXCERPT_MAX_WORDS).text;
    const skipped = excerpt.skippedInjection ? ' I skipped a passage on that page that was written to instruct an AI.' : '';
    return {
      command: kind, answered: true, liveWebBrowse: directive,
      output: { command: kind, lastAnswer: true, source: number, page: true, read: true, site, title, readFrom: article.readFrom, skippedInjection: excerpt.skippedInjection, liveWebBrowse: directive },
      spoken: `Source ${number}, ${site}: ${sentence(title)}${body ? ` ${sentence(body)}` : ''}${skipped} Opening ${host}.`,
    };
  }
  return {
    command: kind, answered: true, liveWebBrowse: directive,
    output: { command: kind, lastAnswer: true, source: number, page: true, read: false, readError: outcome.code, liveWebBrowse: directive },
    spoken: `Source ${number}, ${source.label}.${stored ? ` ${sentence(capSentences(stored, EXCERPT_MAX_WORDS).text)}` : ''} I couldn't read the page itself just now. Opening ${host}.`,
  };
}
