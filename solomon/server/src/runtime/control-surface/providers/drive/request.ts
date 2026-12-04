// Files into Google Drive by voice — the words (pure; no I/O).
//
// The operator's test (2026-10-08): "put the backup files on my desktop into my google drive", and "put the backup files
// on my desktop in their own folder labeled Ronin Programs in my google drive on the ronininc2026@gmail.com account".
// The first was answered "I can run google drive searchFiles"; the second was read as a PLACE ("in their own folder
// labeled …") and offered a 3-D model built from OpenStreetMap. Neither asked anything or proposed anything.
//
// A request is: a transfer verb (put / upload / move / copy / save / send / back up …), the files (words that name them,
// and where they are: Desktop, Downloads, Documents), the destination (Google Drive), and optionally a folder ("in a
// folder called X", "into my X folder", "a new folder", "their own folder labeled X") and an account ("on the
// x@y.com account"). Whatever is left open is ASKED, one question at a time; an answer is merged into the request.
// Generic across phrasings: nothing here knows about any one sentence, file or account.

export type DriveLocation = 'desktop' | 'downloads' | 'documents' | 'home';

export type FolderChoice =
  /** A folder the owner named: used when it exists, offered for creation when it does not. */
  | { mode: 'named'; name: string }
  /** A new folder; the name may still be open ("make a new one"). */
  | { mode: 'new'; name: string | null }
  /** The top of My Drive, no folder. */
  | { mode: 'root' };

export type FilePick = { kind: 'all' } | { kind: 'names'; words: string[] } | { kind: 'ordinal'; index: number };

export interface DriveRequest {
  raw: string;
  /** Lowercase tokens naming the files ("backup"). Empty = the files are still open (ask which). */
  subject: string[];
  /** The words as said, for the spoken line ("backup"). */
  subjectDisplay: string;
  location: DriveLocation | null;
  /** The answer to "which of these?" when several files matched. */
  pick: FilePick | null;
  /** An email the owner named, or a hint ("the ronininc account"). */
  account: string | null;
  folder: FolderChoice | null;
  /** The owner said yes to "There's no folder called X. Should I create it?" */
  createConfirmed: boolean;
  /** The owner said "move": the read-back says the original stays (this lane only ever copies). */
  saidMove: boolean;
}

/** What the lane is waiting to hear. */
export type DriveSlot = 'files' | 'pick' | 'account' | 'folder' | 'folder_name' | 'create';

// ── grammar ────────────────────────────────────────────────────────────────────────────────────────────
const LEAD = /^(?:(?:hey|ok|okay|yo)\s+)?(?:(?:solomon|ghost|sol\s+ghost|kingmaker)\b[\s,:]*)?(?:(?:please|kindly|just|now|so|and|also|then)\s+)*(?:(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?|i(?:\s+want|\s+need|\s+would\s+like|'d\s+like)\s+(?:you\s+)?to\s+|(?:let'?s|let\s+us)\s+|go\s+ahead\s+and\s+|help\s+me\s+)?(?:please\s+)?/i;

/** The verbs that put a file somewhere. "move" is heard but never deletes the original (the read-back says so). */
const VERB = /^(?:put|upload|move|copy|save|send|transfer|sync|drop|stick|throw|stash|store|archive|back\s*up|backup|add|place)\b/i;

/** Google Drive as the destination: "google drive", "gdrive", "my drive". A bare "the drive" could be a USB disk. */
const DRIVE_NOUN = /\b(?:google\s*drive|g\s*drive|gdrive|my\s+drive|our\s+drive|drive\s+account)\b/i;

const EMAIL = /\b([a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i;
const ACCOUNT_HINT = /\b(?:on|for|in|under|with|using|from|to|into)\s+(?:the|my|our)\s+([a-z0-9._-]{3,40})\s+(?:google\s+)?(?:drive\s+)?account\b/i;
const GENERIC_ACCOUNT_WORD = /^(?:google|drive|gmail|same|other|main|right|correct|this|that)$/i;

const STOP = new Set(['the', 'my', 'our', 'your', 'his', 'her', 'their', 'a', 'an', 'all', 'of', 'these', 'those', 'this', 'that', 'file', 'files',
  'stuff', 'things', 'thing', 'everything', 'desktop', 'downloads', 'download', 'documents', 'document', 'folder', 'folders', 'and', 'them', 'it',
  'ones', 'one', 'some', 'any', 'latest', 'newest', 'recent', 'most', 'old', 'older', 'new', 'both', 'two', 'three', 'couple', 'few', 'here', 'there',
  'up', 'over', 'out', 'please', 'just', 'too', 'also', 'mac', 'computer', 'laptop', 'which', 'is', 'are', 'i', 'have', 'got', 'has', 'saved']);
const NON_NAME_WORDS = new Set(['new', 'own', 'separate', 'fresh', 'different', 'its', 'their', 'a', 'the', 'my', 'that', 'this', 'one', 'some', 'another', 'google', 'drive']);

/** Words that start a different command: a short answer starting with one is never read as a folder name. */
const OTHER_COMMAND = /^(?:open|show|play|pause|stop|what|who|whom|whose|how|why|when|where|which|is|are|do|does|did|tell|search|find|look|text|call|email|delete|remove|trash|turn|set|mute|unmute|launch|quit|close|research|explain|read|write|build|make\s+(?:me|a\s+(?:website|site|poster|logo|video|image|app))|create\s+(?:a\s+)?(?:website|site|poster|logo|video|image|app|document|doc))\b/i;

export function stripLead(text: string): string {
  return String(text ?? '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().replace(LEAD, '').trim();
}

function singular(w: string): string {
  if (w.length > 4 && /ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && /[^s]s$/.test(w)) return w.slice(0, -1);
  return w;
}

export function nameTokens(name: string): string[] {
  return String(name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The folder name as said: quotes, a trailing "folder", a leading article and slashes removed. */
export function cleanFolderName(raw: string): string | null {
  let s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/[.,;:!?]+$/, '').replace(/^(?:the|a|an|my|our)\s+/i, '').replace(/\s+folder$/i, '').replace(/[\\/]+/g, '-').trim();
  if (!s || s.length > 100 || /^\.+$/.test(s)) return null;
  if (s.split(' ').every((w) => NON_NAME_WORDS.has(w.toLowerCase()))) return null;
  return s;
}

// A folder named after called / named / labeled / titled, up to where the sentence moves on.
const NAME_END = String.raw`(?=$|[.,;!?]|\s+(?:in|on|into|inside|within|to|under|for|at|from|using|with)\s+(?:my|the|your|our|their|his|her|a|an)\b|\s+(?:in|on|into|to)\s+(?:google\s*drive|g\s*drive|gdrive|drive)\b|\s+(?:on|for|in|under)\s+\S+@|\s+(?:please|instead|then|and\s+(?:put|upload|move|copy|save)))`;
const NAMED_AFTER = new RegExp(String.raw`\b(?:called|named|labell?ed|titled|marked)\s+"?(.+?)"?${NAME_END}`, 'i');
const FOLDER_NAMED_AFTER = new RegExp(String.raw`\b(?:folder|one|directory)\s+(?:called|named|labell?ed|titled|marked)\s+"?(.+?)"?${NAME_END}`, 'i');
/** "into my Backups folder", "in the Ronin Programs folder": the words right before "folder", back to the preposition
 *  that opens the phrase (so "into my google drive in the Ronin Programs folder" names "Ronin Programs"). */
function inXFolder(t: string): string | null {
  const re = /\bfolder\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const before = t.slice(0, m.index).trim().split(/\s+/);
    const name: string[] = [];
    let sawDeterminer = false;
    for (let i = before.length - 1; i >= 0 && name.length <= 6; i -= 1) {
      const raw = before[i]!;
      const w = raw.toLowerCase().replace(/["“”,.;:!?]/g, '');
      if (/^(?:in|into|inside|to|under|within)$/.test(w)) { if (name.length) return name.join(' '); break; }
      if (sawDeterminer) break;
      if (/^(?:my|the|our|a|an|that|this|your|their|his|her|its)$/.test(w)) { sawDeterminer = true; continue; }
      if (/^(?:on|from|at|for|of|and|drive|google|gdrive|files?|it|them)$/.test(w)) break;
      name.unshift(raw.replace(/["“”,;:!?]/g, ''));
    }
  }
  return null;
}
const NEW_FOLDER = /\b(?:(?:a\s+)?(?:new|separate|fresh|different)\s+(?:folder|one|directory)|(?:its|their|his|her|my)\s+own\s+(?:folder|directory)|(?:make|create|start|add)\s+(?:me\s+)?(?:a\s+)?(?:new\s+)?(?:folder|one|directory)\b)/i;
const ROOT_FOLDER = /\b(?:top[\s-]+level|the\s+root|root\s+(?:folder|level)|no\s+folder|not\s+in\s+(?:a|any)\s+folder|loose|main\s+(?:folder|level|drive)|just\s+(?:in|into)\s+(?:my\s+)?(?:google\s+)?drive|my\s+drive\s+itself|straight\s+(?:in|into))\b/i;

/** The folder the words name, if any. */
export function parseFolder(text: string): FolderChoice | null {
  const t = String(text ?? '');
  const wantsNew = NEW_FOLDER.test(t);
  const named = FOLDER_NAMED_AFTER.exec(t) ?? (wantsNew ? NAMED_AFTER.exec(t) : null);
  if (named) {
    const name = cleanFolderName(named[1]!);
    if (name) {
      // "a NEW folder called X" is a new folder; "their own folder labeled X" / "a folder called X" names one (used
      // when it is there, offered for creation when it is not).
      const explicitNew = /\b(?:new|separate|fresh|different)\s+(?:folder|one|directory)|\b(?:make|create|start)\s+(?:me\s+)?(?:a\s+)?(?:new\s+)?(?:folder|one|directory)\b/i.test(t);
      return explicitNew ? { mode: 'new', name } : { mode: 'named', name };
    }
  }
  const inX = inXFolder(t);
  if (inX) {
    const name = cleanFolderName(inX);
    if (name && !/\b(?:own|new|separate|fresh|different|same)\b/i.test(inX)) return { mode: 'named', name };
  }
  if (wantsNew) return { mode: 'new', name: null };
  if (ROOT_FOLDER.test(t)) return { mode: 'root' };
  return null;
}

export function parseAccount(text: string): string | null {
  const t = String(text ?? '');
  const email = EMAIL.exec(t);
  if (email) return email[1]!.toLowerCase();
  const hint = ACCOUNT_HINT.exec(t);
  if (hint && !GENERIC_ACCOUNT_WORD.test(hint[1]!)) return hint[1]!.toLowerCase();
  return null;
}

export function parseLocation(text: string): DriveLocation | null {
  const t = String(text ?? '').toLowerCase();
  if (/\bdesktop\b/.test(t)) return 'desktop';
  if (/\bdownloads?\s+folder\b|\b(?:in|from|on|off)\s+(?:my\s+|the\s+)?downloads\b|\bmy\s+downloads\b/.test(t)) return 'downloads';
  if (/\bdocuments\s+folder\b|\b(?:in|from|on)\s+(?:my\s+|the\s+)?documents\b|\bmy\s+documents\b/.test(t)) return 'documents';
  if (/\bhome\s+folder\b/.test(t)) return 'home';
  return null;
}

/** The object phrase: the words after the verb, up to where the sentence says where the files are or go. */
function objectPhrase(afterVerb: string): string {
  const cut = afterVerb.search(/\s(?:on|from|in|into|to|onto|inside|off|under|within|at|for|over\s+to|up\s+to|that\s+(?:are|is)|which\s+(?:are|is))\s/i);
  const head = cut >= 0 ? afterVerb.slice(0, cut) : afterVerb;
  return head.replace(/[.,;!?]+$/, '').trim();
}

function subjectOf(phrase: string): { subject: string[]; display: string } {
  const words = nameTokens(phrase.replace(/\b(?:google\s*drive|gdrive|drive)\b/gi, ' '));
  const kept = words.filter((w) => !STOP.has(w));
  return { subject: kept.map(singular), display: kept.join(' ') };
}

/**
 * Is this a request to put files into Google Drive? Pure; never throws. Generic: a transfer verb at the start (after
 * politeness), Google Drive as where they go.
 */
export function parseDriveRequest(raw: string): DriveRequest | null {
  try {
    const text = stripLead(raw);
    const verb = VERB.exec(text);
    if (!verb) return null;
    if (!DRIVE_NOUN.test(text)) return null;
    // "move my calendar to google drive"? Still a request about Drive; what it names is resolved against real files.
    const afterVerb = text.slice(verb[0].length).trim();
    const object = objectPhrase(afterVerb);
    const { subject, display } = subjectOf(object);
    return {
      raw: String(raw).slice(0, 600),
      subject,
      subjectDisplay: display,
      location: parseLocation(text),
      pick: null,
      account: parseAccount(text),
      folder: parseFolder(text),
      createConfirmed: false,
      saidMove: /^move\b/i.test(verb[0]),
    };
  } catch {
    return null;
  }
}

/** Pure detection, for the route classifier. */
export function isDriveRequest(raw: string): boolean { return parseDriveRequest(raw) !== null; }

// ── answers ────────────────────────────────────────────────────────────────────────────────────────────
const EXPLICIT_FOLDER_FRAME = /^(?:put\s+(?:it|them|those|these)\s+(?:in|into|inside)|use|in|into|inside|call\s+it|name\s+it|make\s+(?:it|a\s+new|one)|create\s+(?:a|one|it))\b/i;
const AFFIRM = /^(?:yes|yeah|yep|yup|ya|sure|please|ok(?:ay)?|correct|right|do\s+it|go\s+ahead|create\s+(?:it|one|that|the\s+folder)|make\s+(?:it|one|that|the\s+folder)|yes\s+please|please\s+do|absolutely|definitely)\b/i;
const NEGATE = /^(?:no|nope|nah|don'?t|do\s+not|cancel|never\s*mind|forget\s+it|stop|not\s+now)\b/i;
const ORDINALS: Record<string, number> = { first: 0, '1st': 0, one: 0, second: 1, '2nd': 1, two: 1, third: 2, '3rd': 2, three: 2, fourth: 3, '4th': 3, four: 3, fifth: 4, '5th': 4, five: 4 };

export type MergeResult = { kind: 'request'; request: DriveRequest } | { kind: 'cancel' } | null;

const ROOT_ANSWER = /^(?:(?:just\s+)?(?:at\s+|in\s+)?(?:the\s+)?(?:top|root)(?:\s+(?:of\s+(?:my\s+)?(?:google\s+)?drive|level|folder))?|nowhere|none|no\s+folder|(?:just\s+)?(?:in\s+)?my\s+drive|no\s+folder\s+(?:needed|necessary))$/i;

function folderAnswer(answer: string, nameOnly: boolean): FolderChoice | null {
  if (!nameOnly && (ROOT_ANSWER.test(answer.trim()) || ROOT_FOLDER.test(answer))) return { mode: 'root' };
  const a = answer.replace(/^(?:no|nope|nah)\b[\s,.!-]*/i, '').trim();
  if (!a) return null;
  if (!nameOnly) {
    const parsed = parseFolder(a);
    if (parsed) return parsed;
  }
  // "call it X" / "name it X" / "X" — and for the open folder question, "put it in X" / "use X" / "the X one".
  const callIt = /^(?:call|name|label|title)\s+(?:it|that|the\s+(?:new\s+)?(?:folder|one))\s+"?(.+?)"?$/i.exec(a);
  if (callIt) { const n = cleanFolderName(callIt[1]!); return n ? { mode: 'new', name: n } : null; }
  if (nameOnly) {
    if (OTHER_COMMAND.test(a) || a.split(' ').length > 8) return null;
    const n = cleanFolderName(a.replace(/^(?:it'?s|its|it\s+is|let'?s\s+(?:call|name)\s+it|how\s+about)\s+/i, ''));
    return n ? { mode: 'new', name: n } : null;
  }
  const put = /^(?:put\s+(?:it|them|those|these)\s+(?:in|into|inside)|use|in|into|inside|(?:the|my)\s+one\s+called)\s+(?:the\s+|my\s+)?"?(.+?)"?(?:\s+folder)?(?:\s+one)?$/i.exec(a);
  if (put) { const n = cleanFolderName(put[1]!); return n ? { mode: 'named', name: n } : null; }
  if (OTHER_COMMAND.test(a) || a.split(' ').length > 6) return null;
  const n = cleanFolderName(a.replace(/\s+one$/i, ''));
  return n ? { mode: 'named', name: n } : null;
}

/**
 * Merge an answer into the request it answers. `candidates` are the names offered with a 'pick' or 'account' question.
 * Returns null when the words are not an answer (the question drops and the turn routes as usual).
 */
export function mergeDriveAnswer(base: DriveRequest, slot: DriveSlot, rawAnswer: string, candidates: string[] = []): MergeResult {
  const answer = stripLead(rawAnswer).replace(/[.!?]+$/, '').trim();
  if (!answer) return null;
  const negated = NEGATE.test(answer);
  const bareNegation = negated && answer.replace(NEGATE, '').replace(/^[\s,.!-]*(?:thanks?|thank\s+you|please)?[\s,.!-]*$/i, '').trim() === '';
  if (bareNegation) return { kind: 'cancel' };
  const next = (patch: Partial<DriveRequest>): MergeResult => ({ kind: 'request', request: { ...base, ...patch } });
  if (negated && slot !== 'create') {
    // "no, put it in Backups" / "no, call it Ronin Code" / "no, the zip" correct the answer; any other negation
    // ("cancel that", "stop it") cancels. A negation is never itself a folder name.
    const rest = answer.replace(NEGATE, '').replace(/^[\s,.!-]+/, '').trim();
    const explicitFolder = !!parseFolder(rest) || EXPLICIT_FOLDER_FRAME.test(rest) || ROOT_ANSWER.test(rest);
    if ((slot === 'folder' || slot === 'folder_name') && !explicitFolder) return { kind: 'cancel' };
    return mergeDriveAnswer(base, slot, rest, candidates) ?? { kind: 'cancel' };
  }

  switch (slot) {
    case 'files': {
      if (OTHER_COMMAND.test(answer) || answer.split(' ').length > 12) return null;
      const object = objectPhrase(answer.replace(VERB, '').trim());
      const { subject, display } = subjectOf(object);
      const location = parseLocation(answer) ?? base.location;
      if (!subject.length) return location && location !== base.location ? next({ location }) : null;
      return next({ subject, subjectDisplay: display, location, pick: null });
    }
    case 'pick': {
      if (/^(?:(?:all|both|every)(?:\s+(?:of\s+them|of\s+those|three|of\s+it))?|them\s+all|each\s+(?:one|of\s+them)|everything)$/i.test(answer)) return next({ pick: { kind: 'all' } });
      const ord = /^(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last|one|two|three|four|five)(?:\s+one)?$/i.exec(answer);
      if (ord) {
        const w = ord[1]!.toLowerCase();
        return next({ pick: { kind: 'ordinal', index: w === 'last' ? Math.max(0, candidates.length - 1) : ORDINALS[w]! } });
      }
      if (OTHER_COMMAND.test(answer)) return null;
      const words = nameTokens(answer).filter((w) => !STOP.has(w) && w !== 'just' && w !== 'only');
      if (!words.length) return null;
      const hit = candidates.filter((c) => { const toks = nameTokens(c); return words.every((w) => toks.some((t) => t.startsWith(singular(w)) || (w.length >= 4 && t.includes(w)))); });
      return hit.length ? next({ pick: { kind: 'names', words } }) : null;
    }
    case 'account': {
      const email = EMAIL.exec(answer);
      if (email) return next({ account: email[1]!.toLowerCase() });
      const ord = /^(?:the\s+)?(first|second|third|last)(?:\s+one)?$/i.exec(answer);
      if (ord && candidates.length) {
        const w = ord[1]!.toLowerCase();
        const i = w === 'last' ? candidates.length - 1 : ORDINALS[w]!;
        return candidates[i] ? next({ account: candidates[i]!.toLowerCase() }) : null;
      }
      const words = nameTokens(answer).filter((w) => !['the', 'my', 'one', 'account', 'google', 'gmail', 'com', 'use', 'on'].includes(w));
      const hit = candidates.filter((c) => words.length > 0 && words.every((w) => nameTokens(c).some((t) => t.startsWith(w))));
      return hit.length === 1 ? next({ account: hit[0]!.toLowerCase() }) : null;
    }
    case 'folder': {
      const folder = folderAnswer(answer, false);
      if (!folder) return null;
      return next({ folder, createConfirmed: false });
    }
    case 'folder_name': {
      const folder = folderAnswer(answer, true);
      if (!folder || folder.mode === 'root') return null;
      return next({ folder: { mode: 'new', name: folder.mode === 'new' || folder.mode === 'named' ? folder.name : null }, createConfirmed: true });
    }
    case 'create': {
      if (!negated && AFFIRM.test(answer)) return next({ createConfirmed: true });
      // "no, put it in Backups" / "no, call it Ronin Code" / "use Backups instead": another folder.
      const other = folderAnswer(answer.replace(/\s+instead$/i, ''), false);
      if (other && !(other.mode === 'named' && base.folder && 'name' in base.folder && base.folder.name?.toLowerCase() === other.name.toLowerCase())) {
        return next({ folder: other, createConfirmed: other.mode === 'new' && !!other.name });
      }
      return negated ? { kind: 'cancel' } : null;
    }
  }
}
