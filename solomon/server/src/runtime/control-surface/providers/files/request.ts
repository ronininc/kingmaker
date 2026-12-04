// File cleanup by voice — what the owner said (pure; no I/O, no model).
//
// parseCleanupRequest("delete my old Blender versions")      → subject [blender], selection all_except_latest
// parseCleanupRequest("clean up the installers in Downloads except the newest")
//                                                            → kind installer, location downloads, all_except_latest
// parseCleanupRequest("delete the duplicate exports")         → subject [export], selection duplicates
// parseCleanupRequest("delete my files")                      → vague (it asks what and where; it never bulk-matches)
// parseCleanupRequest("delete the 3pm meeting")               → null (not about files: another lane's request)
//
// parseSelection understands at least: all except the latest (N), keep the newest, the oldest (N), everything but
// <version>, only <version>, <version> and <version>, the duplicates, all of them, the first/second one, and "old /
// older / previous versions". Spoken numbers ("four point two") become digits first.
import { stripPoliteness } from '../../agent/text.js';

export type CleanupLocation = 'downloads' | 'desktop' | 'documents' | 'applications' | 'home';
export type CleanupKind = 'app' | 'installer';
export type Selection =
  | { kind: 'all_except_latest'; keep: number }
  | { kind: 'oldest'; count: number }
  | { kind: 'latest'; count: number }
  | { kind: 'except_versions'; versions: string[] }
  | { kind: 'only_versions'; versions: string[] }
  | { kind: 'duplicates' }
  | { kind: 'all' }
  | { kind: 'ordinal'; indexes: number[] };

export interface CleanupRequest {
  raw: string;
  /** Lowercase, stemmed name words ("exports" → "export"). */
  subject: string[];
  /** The subject as said, for speech. */
  subjectDisplay: string;
  kind: CleanupKind | null;
  location: CleanupLocation | null;
  selection: Selection | null;
  /** strong: clearly about files (a kind, a place, versions, copies, a selection); weak: a verb and a bare name. */
  strength: 'strong' | 'weak';
}
export type ParsedCleanup =
  | { type: 'request'; request: CleanupRequest }
  | { type: 'vague'; location: CleanupLocation | null; raw: string };

// ── spoken numbers ─────────────────────────────────────────────────────────────────────────────────────
const NUM_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};
const COUNT_WORDS: Record<string, number> = { ...NUM_WORDS, a: 1, an: 1, single: 1, couple: 2, both: 2, few: 3 };
function numTok(tok: string | undefined, allowOh = false): string | null {
  if (!tok) return null;
  if (/^\d{1,5}$/.test(tok)) return tok;
  if (tok in NUM_WORDS) return String(NUM_WORDS[tok]);
  if (allowOh && (tok === 'oh' || tok === 'o')) return '0';
  return null;
}

/** "four point two" → "4.2", "five point oh" → "5.0", "version three" → "version 3". */
export function spokenNumbersToDigits(text: string): string {
  const toks = text.split(' ');
  const out: string[] = [];
  for (let i = 0; i < toks.length; i += 1) {
    const first = numTok(toks[i]);
    if (first !== null && (toks[i + 1] === 'point' || toks[i + 1] === 'dot') && numTok(toks[i + 2], true) !== null) {
      let v = first;
      let j = i + 1;
      while ((toks[j] === 'point' || toks[j] === 'dot') && numTok(toks[j + 1], true) !== null) { v += `.${numTok(toks[j + 1], true)}`; j += 2; }
      out.push(v); i = j - 1; continue;
    }
    if ((toks[i - 1] === 'version' || toks[i - 1] === 'v') && first !== null) { out.push(first); continue; }
    out.push(toks[i]!);
  }
  return out.join(' ');
}

/** Lowercase, words and version dots only. */
export function normalizeSpoken(text: string): string {
  let t = String(text ?? '').normalize('NFKC').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”"]/g, ' ');
  t = t.replace(/[^\p{L}\p{N}\s'.]/gu, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
  return spokenNumbersToDigits(t);
}

function count(word: string | undefined, fallback: number): number {
  if (!word) return fallback;
  if (/^\d{1,3}$/.test(word)) return Math.max(1, Number(word));
  return COUNT_WORDS[word] ?? fallback;
}

const VERSION_TOKEN = /\b(?:v|version )?(\d{1,4}(?:\.\d{1,5}){1,3})\b|\b(?:v|version )(\d{1,4})\b/g;
function versionsIn(text: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  VERSION_TOKEN.lastIndex = 0;
  while ((m = VERSION_TOKEN.exec(text))) out.push(m[1] ?? m[2]!);
  return [...new Set(out)];
}

const LATEST = '(?:latest|newest|most recent|current|recent|last|new)';
const KEEPERS = '(?:except(?: for)?|but(?: not)?|other than|apart from|besides|aside from|save for|minus|not|without)';
const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5 };

/** The selection a phrase states, or null. Later, more specific forms win over the bare adjectives. */
export function parseSelection(raw: string): Selection | null {
  const t = normalizeSpoken(raw);
  if (!t) return null;
  let m: RegExpExecArray | null;
  if (/\b(?:duplicates?|dupes?|copies|the copy|extra copies)\b/.test(t)) return { kind: 'duplicates' };
  // all except the latest (N) / keep the newest (N) / don't delete the latest
  if ((m = new RegExp(`\\b${KEEPERS}\\s+(?:the\\s+)?(?:(\\w+)\\s+)?${LATEST}(?:\\s+(\\w+))?`).exec(t))
    || (m = new RegExp(`\\b(?:keep(?:ing)?|leave|leaving|save|saving)\\s+(?:only\\s+|just\\s+)?(?:the\\s+)?(?:(\\w+)\\s+)?${LATEST}(?:\\s+(\\w+))?`).exec(t))
    || (m = new RegExp(`\\b(?:don't|dont|do not|never)\\s+(?:delete|remove|touch|trash)\\s+(?:the\\s+)?(?:(\\w+)\\s+)?${LATEST}(?:\\s+(\\w+))?`).exec(t))) {
    const n = m[1] && m[1] !== 'one' && (m[1]! in COUNT_WORDS || /^\d+$/.test(m[1]!)) ? count(m[1], 1) : count(m[2] && (m[2]! in COUNT_WORDS || /^\d+$/.test(m[2]!)) ? m[2] : undefined, 1);
    return { kind: 'all_except_latest', keep: n };
  }
  // only 4.2 / just 4.2 and 4.5 (before "not 4.5": "only 4.2, not 4.5" means 4.2)
  if ((m = /\b(?:only|just)\s+(?:the\s+)?(.+)$/.exec(t))) {
    const said = m[1]!.split(new RegExp(`\\b(?:${KEEPERS}|keep(?:ing)?|leave|leaving)\\b`))[0]!;
    const v = versionsIn(said);
    if (v.length) return { kind: 'only_versions', versions: v };
  }
  // everything but 4.5 / keep 5.0 / not 4.5
  if ((m = new RegExp(`\\b(?:${KEEPERS}|keep(?:ing)?|leave|leaving|save)\\s+(?:for\\s+)?(?:the\\s+)?(.+)$`).exec(t))) {
    const v = versionsIn(m[1]!);
    if (v.length) return { kind: 'except_versions', versions: v };
  }
  // the oldest (N) / the N oldest
  if ((m = /\b(?:the\s+)?(?:(\w+)\s+)?(?:oldest|earliest)(?:\s+(\w+))?\b/.exec(t))) {
    const before = m[1] && (m[1] in COUNT_WORDS || /^\d+$/.test(m[1])) && m[1] !== 'the' ? m[1] : undefined;
    const after = m[2] && (m[2] in COUNT_WORDS || /^\d+$/.test(m[2])) && m[2] !== 'one' ? m[2] : undefined;
    return { kind: 'oldest', count: count(before ?? after, 1) };
  }
  // only 4.2 / just 4.2 and 4.5 / 4.2
  const versions = versionsIn(t);
  if (versions.length) return { kind: 'only_versions', versions };
  // old / older / previous / outdated versions
  if (/\b(?:old|older|previous|outdated|earlier|prior|obsolete|stale)\b/.test(t)) return { kind: 'all_except_latest', keep: 1 };
  // the first (two) / the second one
  if ((m = /\b(?:the\s+)?(first|second|third|fourth|fifth|sixth)(?:\s+(?!and\b)(\w+))?(?:\s+(?:and|&)\s+(?:the\s+)?(first|second|third|fourth|fifth|sixth))?\b/.exec(t))) {
    const start = ORDINALS[m[1]!]!;
    const n = m[2] && m[2] !== 'one' && (m[2] in COUNT_WORDS || /^\d+$/.test(m[2])) ? count(m[2], 1) : 1;
    const idx = Array.from({ length: n }, (_, i) => start + i);
    if (m[3]) idx.push(ORDINALS[m[3]]!);
    return { kind: 'ordinal', indexes: [...new Set(idx)].sort((a, b) => a - b) };
  }
  // the newest (N) — only after the "except/keep the newest" forms above
  if ((m = new RegExp(`\\b(?:the\\s+)?(?:(\\w+)\\s+)?${LATEST}\\b(?:\\s+(\\w+))?`).exec(t)) && !/\bnew\b/.test(m[0])) {
    const n = m[1] && m[1] !== 'the' && (m[1] in COUNT_WORDS || /^\d+$/.test(m[1])) ? count(m[1], 1) : (m[2] && m[2] !== 'one' && (m[2] in COUNT_WORDS || /^\d+$/.test(m[2])) ? count(m[2], 1) : 1);
    return { kind: 'latest', count: n };
  }
  if (/^(?:all|all of them|them all|every one|everything|all of it|the lot|every version|all versions|all the versions|every single one|both|both of them)$/.test(t.replace(/^(?:delete|remove|trash)\s+/, ''))) return { kind: 'all' };
  if (/\b(?:all|every)\b/.test(t) && !/\bexcept|but\b/.test(t)) return { kind: 'all' };
  return null;
}

// ── the request ────────────────────────────────────────────────────────────────────────────────────────
const LEAD = /^(?:(?:help me|i want to|i'd like to|id like to|i need to|i wanna|let's|lets|go ahead and|find and|please|can you|could you|would you)\s+)+/;
const VERB = /^(delete|remove|trash|bin|uninstall|get rid of|clean up|cleanup|clean out|clear out|tidy up|throw away|throw out|toss|purge)\b\s*/;
/** An object that is not a file: another lane's request ("delete the 3pm meeting", "remove the background"). */
const NOT_FILES = /\b(?:events?|meetings?|appointments?|calendar|e ?mails?|mail|messages?|texts?|sms|chats?|reminders?|notes?|contacts?|goals?|tasks?|todos?|lines?|sentences?|paragraphs?|backgrounds?|watermarks?|tabs?|windows?|bookmarks?|history|cookies|cache|caches|accounts?|posts?|comments?|leads?|deals?|websites?|site|pages?|headers?|footers?|sections?|rows?|columns?|cells?|alarms?|timers?|playlists?|songs?|branch(?:es)?|commits?|repos?|repositories|issues?|tickets?|subscriptions?|orders?|cart|passwords?|tokens?)\b/;
const PHOTO_WORDS = /\b(?:photos?|pictures?|pics?|images?|videos?)\b/;
const LOCATION_RX = /\b(?:(?:in|from|on|inside|under|out of|off)\s+)?(?:(?:my|the)\s+)?(downloads?(?: folder)?|desktop|documents?(?: folder)?|home folder|apps folder|applications folder|(?:in|from|under) applications)\b/;
const KIND_INSTALLER = /\b(?:installers?|dmgs?|pkgs?|disk images?|setup files?|install files?)\b/;
const KIND_APP = /\b(?:apps?|applications?|programs?)\b/;
/** Nouns that only ever mean files: the request is unmistakably about files ("strong"). */
const STRONG_FILE_NOUNS = /\b(?:files?|folders?|installers?|dmgs?|pkgs?|zips?|downloads?|apps?|applications?|disk images?)\b/;
/** Places on screen, never files ("remove Slack from my dock"). */
const UI_PLACES = /\b(?:dock|menu ?bar|login items?|widgets?|notification center|status bar|tool ?bar|side ?bar|home screen|start menu|launchpad)\b/;
const STOP = new Set(['the', 'my', 'a', 'an', 'all', 'of', 'any', 'some', 'every', 'everything', 'these', 'those', 'them', 'old', 'older', 'oldest',
  'previous', 'earlier', 'prior', 'outdated', 'obsolete', 'stale', 'unused', 'extra', 'other', 'newer', 'newest', 'latest', 'recent', 'current',
  'version', 'versions', 'copy', 'copies', 'duplicate', 'duplicates', 'dupe', 'dupes', 'file', 'files', 'folder', 'folders', 'stuff', 'things',
  'thing', 'items', 'item', 'ones', 'one', 'in', 'from', 'on', 'at', 'to', 'for', 'with', 'out', 'up', 'off', 'away', 'and', 'or', 'please', 'now',
  'installer', 'installers', 'app', 'apps', 'application', 'applications', 'program', 'programs', 'dmg', 'dmgs', 'pkg', 'pkgs', 'disk', 'image',
  'images', 'setup', 'install', 'downloads', 'download', 'desktop', 'documents', 'document', 'computer', 'mac', 'laptop', 'drive', 'storage',
  'space', 'junk', 'clutter', 'mess', 'home', 'except', 'but', 'keep', 'keeping', 'leave', 'leaving', 'save', 'only', 'just', 'not', "don't",
  'dont', 'do', 'delete', 'remove', 'trash', 'touch', 'than', 'apart', 'besides', 'aside', 'minus', 'without', 'last', 'first', 'second', 'third',
  'fourth', 'fifth', 'both', 'two', 'three', 'four', 'five', 'few', 'couple', 'single', 'lot', 'most', 'new', 'v', 'no', 'yes', 'i', 'me', 'we',
  'our', 'your', 'there', 'here', 'that', 'this', 'it', 'which', 'are', 'is', 'mine', 'their', 'have', 'got', 'like', 'want', 'need']);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function locationOf(t: string): CleanupLocation | null {
  const m = LOCATION_RX.exec(t);
  if (!m) return null;
  const w = m[1]!;
  if (w.startsWith('download')) return 'downloads';
  if (w === 'desktop') return 'desktop';
  if (w.startsWith('document')) return 'documents';
  if (w === 'home folder') return 'home';
  return 'applications';
}

/** Is this the start of a cleanup request? Returns the verb-stripped object text, or null. */
export function cleanupObject(raw: string): string | null {
  const t = normalizeSpoken(stripPoliteness(String(raw ?? '')).text).replace(LEAD, '');
  const m = VERB.exec(t);
  if (!m) return null;
  return t.slice(m[0].length).trim();
}

export function parseCleanupRequest(raw: string): ParsedCleanup | null {
  const text = String(raw ?? '');
  if (text.length > 300) return null;
  const object = cleanupObject(text);
  if (object === null) return null;
  const location = locationOf(object);
  const kind: CleanupKind | null = KIND_INSTALLER.test(object) ? 'installer' : (KIND_APP.test(object.replace(LOCATION_RX, ' ')) ? 'app' : (location === 'applications' ? 'app' : null));
  const objectWithoutPlace = object.replace(LOCATION_RX, ' ');
  // A bare pronoun ("delete them", "delete it") names nothing here: the staged-folder commands own those words.
  if (/^(?:(?:all of|each of|every one of)\s+)?(?:it|that|this|them|those|these)(?:\s+(?:all|now|too))?$/.test(objectWithoutPlace.trim())) return null;
  if (UI_PLACES.test(object)) return null;
  // Strong: a kind, a place or a noun that only means files. Anything else ("old Blender versions", "the duplicate
  // exports", a bare name) is weak: claimed only for the owner and only when something matches, so another lane's
  // words ("remove the old versions of the header") are never answered with a file search.
  const fileContext = !!(kind || location || STRONG_FILE_NOUNS.test(object));
  if (!fileContext && NOT_FILES.test(objectWithoutPlace)) return null;
  if (PHOTO_WORDS.test(objectWithoutPlace) && !location) return null;
  const selection = parseSelection(object);
  // The subject: what is left once the place, the kind, the selection words, versions and filler are gone.
  const versionFree = objectWithoutPlace.replace(/\b(?:v|version )?\d{1,4}(?:\.\d{1,5}){1,3}\b|\b(?:v|version )\d{1,4}\b/g, ' ');
  const words = versionFree.split(/\s+/).filter(Boolean).filter((w) => !STOP.has(w) && !/^\d+$/.test(w) && w.length > 1);
  const subject = [...new Set(words.map(stem))].slice(0, 6);
  const subjectDisplay = words.join(' ');
  const generic = /^(?:(?:my|the|all|all my|all the|some|any|these|those)\s+)*(?:files?|stuff|things|everything|items|documents?|folders?|junk|clutter|mess|computer|mac|laptop|disk|drive|storage|space)$/.test(objectWithoutPlace.trim());
  if (!subject.length && !kind && selection?.kind !== 'duplicates') return { type: 'vague', location, raw: text };
  if (generic && !kind && selection?.kind !== 'duplicates') return { type: 'vague', location, raw: text };
  return { type: 'request', request: { raw: text, subject, subjectDisplay, kind, location, selection, strength: fileContext ? 'strong' : 'weak' } };
}

/** An answer to one of the cleanup questions, merged over the request it answers. Null when the words answer
 *  nothing (a new command or an unrelated question): the question is then dropped, never glued on. */
export function mergeAnswer(base: CleanupRequest, answer: string): CleanupRequest | null {
  const raw = String(answer ?? '').trim();
  const t = normalizeSpoken(stripPoliteness(raw).text);
  if (!t || t.split(' ').length > 14) return null;
  if (/^(?:what|who|how|why|when|where's|wheres|which one is|is|are|do|does|did|can|could|will|would|should|open|close|quit|play|pause|send|call|text|show|tell|search|go|turn|set|make|create|write|read|start|stop|look|find|hey|ok|okay)\b/.test(t)) return null;
  const parsed = parseCleanupRequest(`delete ${t.replace(/^(?:delete|remove|trash|get rid of)\s+/, '')}`);
  const selection = parseSelection(t);
  const location = locationOf(t);
  const kind: CleanupKind | null = KIND_INSTALLER.test(t) ? 'installer' : (KIND_APP.test(t.replace(LOCATION_RX, ' ')) ? 'app' : null);
  const req = parsed?.type === 'request' ? parsed.request : null;
  const newSubject = !base.subject.length && req?.subject.length ? req.subject : null;
  if (!selection && !location && !kind && !newSubject) return null;
  return {
    raw: `${base.raw} ${raw}`.trim(),
    subject: newSubject ?? base.subject,
    subjectDisplay: newSubject ? req!.subjectDisplay : base.subjectDisplay,
    kind: kind ?? base.kind,
    location: location ?? base.location,
    selection: selection ?? base.selection,
    strength: 'strong',
  };
}

// ── the staged folder ─────────────────────────────────────────────────────────────────────────────────
const FOLDER = '(?:the\\s+)?(?:sol ghost\\s+)?to delete folder';
const EXPLICIT_TRASH = new RegExp(`^(?:delete|trash|empty|clear out|bin)\\s+(?:${FOLDER}|(?:everything|what's|whats|the files|the items|all)\\s+in\\s+${FOLDER}|the staged (?:files|items|stuff))(?:\\s+(?:now|for good))?$`);
const EXPLICIT_RESTORE = new RegExp(`^(?:put back|restore|undo)\\s+(?:the staged (?:files|items|stuff)|(?:everything|what's|whats|the files|the items)\\s+in\\s+${FOLDER})$|^put (?:the staged (?:files|items)|everything in ${FOLDER}) back$`);
const BARE_TRASH = /^(?:yes\s+)?(?:delete|trash|bin|get rid of|throw away|throw out)\s+(?:them|those|these|them all|all of them|them for good)(?:\s+(?:now|for good|please))?$|^(?:finish deleting(?: them)?|finish the delete)(?:\s+(?:now|please))?$/;
const BARE_RESTORE = /^(?:put (?:them|those|these|it|everything|the files|the items) back(?: where (?:they|it) (?:was|were))?|put back (?:the files|the items|them|those|everything)|restore (?:them|those|these|it|the files|the items|everything)|bring (?:them|those|it) back|move (?:them|those|it) back|undo (?:that|it|the move))(?:\s+(?:now|please))?$/;

/** "delete them" / "put them back" after staging. explicit = names the To Delete folder (state-independent). */
export function parseStagedCommand(raw: string): { action: 'trash' | 'restore'; explicit: boolean } | null {
  const t = normalizeSpoken(stripPoliteness(String(raw ?? '')).text).replace(/^(?:(?:hey|ok|okay)\s+)?(?:solomon|ghost|sol)\s+/, '');
  if (!t || t.split(' ').length > 12) return null;
  if (EXPLICIT_TRASH.test(t)) return { action: 'trash', explicit: true };
  if (EXPLICIT_RESTORE.test(t)) return { action: 'restore', explicit: true };
  if (BARE_TRASH.test(t)) return { action: 'trash', explicit: false };
  if (BARE_RESTORE.test(t)) return { action: 'restore', explicit: false };
  return null;
}
