// File cleanup by voice — families, the owner's selection, and what Solomon says back (pure except hashing).
//
// The outcome of a request is one of:
//   question       the request is ambiguous ("I found Blender 4.2, 4.5 and 5.0. Which would you like to delete?")
//   propose        a read-back of exactly what would move to the To Delete folder, and what stays
//   nothing        nothing to do ("There's only one Blender, so there's no older version to delete.")
//   not_found      nothing matched (it says where it looked and how to be specific)
//   too_many       more than MAX_STAGE_ITEMS: narrow it down
import { compareRank, memberLabel, versionMatches } from './versions.js';
import { hashFile, INSTALLER_EXTS, type Candidate } from './search.js';
import type { CleanupRequest, Selection } from './request.js';

export const MAX_STAGE_ITEMS = 50;

export type FamilyKind = 'app' | 'installer' | 'file' | 'folder';
export interface Family { key: string; kind: FamilyKind; name: string; locations: string[]; members: Candidate[] }

export type PlanOutcome =
  | { type: 'question'; slot: 'which' | 'what' | 'where'; line: string }
  | { type: 'propose'; stage: Candidate[]; keep: Candidate[]; summary: string; label: string }
  | { type: 'nothing'; line: string }
  | { type: 'not_found'; line: string }
  | { type: 'too_many'; line: string };

const KIND_ORDER: Record<FamilyKind, number> = { app: 0, installer: 1, file: 2, folder: 3 };

function familyKind(c: Candidate): FamilyKind {
  if (c.isApp) return 'app';
  if (INSTALLER_EXTS.has(c.parsed.ext)) return 'installer';
  return c.isDir ? 'folder' : 'file';
}

export function groupFamilies(candidates: Candidate[]): Family[] {
  const map = new Map<string, Family>();
  for (const c of candidates) {
    const kind = familyKind(c);
    const key = `${kind}:${kind === 'app' ? '' : c.parsed.ext}:${c.parsed.base}`;
    let f = map.get(key);
    if (!f) { f = { key, kind, name: c.parsed.baseDisplay, locations: [], members: [] }; map.set(key, f); }
    f.members.push(c);
    if (!f.locations.includes(c.location)) f.locations.push(c.location);
  }
  const fams = [...map.values()];
  for (const f of fams) f.members.sort((a, b) => compareRank(a, b));
  return fams.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

// ── speech ─────────────────────────────────────────────────────────────────────────────────────────────
export function formatBytes(n: number, approx = false): string {
  const v = Math.max(0, Number(n) || 0);
  const units: Array<[number, string]> = [[1e12, 'TB'], [1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']];
  for (const [u, label] of units) if (v >= u) { const x = v / u; return `${approx ? 'at least ' : ''}${x >= 100 ? Math.round(x) : Math.round(x * 10) / 10} ${label}`; }
  return `${v} bytes`;
}
export function listWords(xs: string[], max = 4): string {
  const shown = xs.slice(0, max);
  const more = xs.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const NOUN: Record<FamilyKind, [string, string]> = { app: ['app', 'apps'], installer: ['installer', 'installers'], file: ['file', 'files'], folder: ['folder', 'folders'] };

/** "Blender 4.2" for an app or a versioned member; the file name otherwise. */
export function fullLabel(c: Candidate): string {
  if (c.isApp) return clip(c.parsed.versionText ? `${c.parsed.baseDisplay} ${c.parsed.versionText}` : c.name.replace(/\.app$/i, ''));
  return clip(c.name);
}
function shortLabel(c: Candidate, fam: Family): string {
  return fam.members.length > 1 && (fam.kind === 'app' || (c.parsed.versionText && !c.parsed.sequenceOnly)) ? clip(memberLabel(c.parsed)) : fullLabel(c);
}
/** "Blender 4.2, 4.5 and 5.0" / "3 Report files: …" */
function familyListing(f: Family): string {
  const labels = f.members.map((m) => shortLabel(m, f));
  if (f.kind === 'app') return f.members.length === 1 ? fullLabel(f.members[0]!) : `${clip(f.name, 40)} ${listWords(labels, 5)}`;
  if (f.members.length === 1) return fullLabel(f.members[0]!);
  return `${f.members.length} ${clip(f.name, 40)} ${NOUN[f.kind][1]}: ${listWords(labels, 5)}`;
}
const where = (locs: string[]) => listWords([...new Set(locs)], 3);
const total = (xs: Candidate[]) => xs.reduce((n, c) => n + c.size, 0);
const anyApprox = (xs: Candidate[]) => xs.some((c) => c.sizeApprox);

export function readBack(stage: Candidate[], keep: Candidate[], fams: Family[], selection: Selection | null): string {
  const size = formatBytes(total(stage), anyApprox(stage));
  if (fams.length === 1) {
    const f = fams[0]!;
    const found = familyListing(f);
    const s = stage.map((c) => shortLabel(c, f));
    const k = keep.map((c) => shortLabel(c, f));
    const lead = f.members.length > 1 ? `I found ${found} in ${where(f.locations)}. ` : `I found ${found} in ${where(f.locations)}. `;
    const move = f.members.length > 1 && f.kind === 'app' ? `Move ${listWords(s)}` : `Move ${stage.length === 1 ? 'it' : listWords(s)}`;
    return `${lead}${move} (${size}) to the To Delete folder on your Desktop${k.length ? ` and keep ${listWords(k, 3)}` : ''}?`;
  }
  const locs = where(stage.map((c) => c.location));
  const names = listWords(stage.map((c) => fullLabel(c)), 4);
  const keepPart = !keep.length ? '' : selection?.kind === 'all_except_latest' ? `, and keep the newest of each (${keep.length})` : selection?.kind === 'duplicates' ? `, and keep one of each (${keep.length})` : `, and keep the other ${keep.length}`;
  return `I found ${stage.length + keep.length} matching items in ${where(fams.flatMap((f) => f.locations))}. Move ${stage.length === 1 ? 'this one' : `these ${stage.length}`} from ${locs} (${size}) to the To Delete folder on your Desktop: ${names}${keepPart}?`;
}

// ── selection ──────────────────────────────────────────────────────────────────────────────────────────
const VERSION_RELATIVE = new Set(['all_except_latest', 'oldest', 'latest', 'except_versions', 'only_versions']);

/** Identical-content copies among the candidates (regular files only): keep the original, stage the rest. */
export async function contentDuplicates(cands: Candidate[]): Promise<{ stage: Candidate[]; keep: Candidate[] }> {
  const bySize = new Map<number, Candidate[]>();
  for (const c of cands) if (!c.isDir && c.size > 0) { const l = bySize.get(c.size) ?? []; l.push(c); bySize.set(c.size, l); }
  const stage: Candidate[] = [];
  const keep: Candidate[] = [];
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map<string, Candidate[]>();
    for (const c of group) { const h = await hashFile(c.path); if (!h) continue; const l = byHash.get(h) ?? []; l.push(c); byHash.set(h, l); }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      // The original: no copy marker, the fewest "final"s, the shortest name, the oldest file.
      const sorted = [...same].sort((a, b) => a.parsed.copyIndex - b.parsed.copyIndex || a.parsed.finalCount - b.parsed.finalCount || a.name.length - b.name.length || a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
      keep.push(sorted[0]!);
      stage.push(...sorted.slice(1));
    }
  }
  return { stage, keep };
}

function applyToFamily(f: Family, sel: Selection): { stage: Candidate[]; keep: Candidate[] } {
  const m = f.members;
  const split = (pick: (c: Candidate, i: number) => boolean) => ({ stage: m.filter(pick), keep: m.filter((c, i) => !pick(c, i)) });
  switch (sel.kind) {
    case 'all_except_latest': return split((_, i) => i < m.length - sel.keep);
    case 'oldest': return split((_, i) => i < sel.count);
    case 'latest': return split((_, i) => i >= m.length - sel.count);
    case 'only_versions': return split((c) => sel.versions.some((v) => versionMatches(c.parsed, v)));
    case 'except_versions': return split((c) => !sel.versions.some((v) => versionMatches(c.parsed, v)));
    case 'all': return split(() => true);
    default: return { stage: [], keep: [...m] };
  }
}

export interface PlanInput { request: CleanupRequest; candidates: Candidate[]; searchedLabels: string[] }

export async function planCleanup(input: PlanInput): Promise<PlanOutcome> {
  const { request: req } = input;
  const subject = req.subjectDisplay ? `“${clip(req.subjectDisplay, 40)}”` : req.kind === 'installer' ? 'installers' : req.kind === 'app' ? 'apps' : 'files';
  const looked = listWords(input.searchedLabels, 5) || 'your folders';
  if (!input.candidates.length) {
    return { type: 'not_found', line: `I couldn't find anything matching ${subject} in ${looked}. Tell me what it's called and where it is, like: delete the old Blender installers in Downloads.` };
  }
  let fams = groupFamilies(input.candidates);
  const sel = req.selection;

  if (sel?.kind === 'duplicates') {
    const d = await contentDuplicates(input.candidates);
    if (!d.stage.length) return { type: 'nothing', line: `I didn't find any identical copies of ${subject} in ${looked}, so there's nothing to clean up. A file named like a copy that isn't byte-for-byte the same is a different version, so I left those alone.` };
    if (d.stage.length > MAX_STAGE_ITEMS) return { type: 'too_many', line: tooMany(d.stage.length) };
    const used = groupFamilies([...d.stage, ...d.keep]);
    const size = formatBytes(total(d.stage), anyApprox(d.stage));
    const summary = `I found ${d.stage.length} identical ${d.stage.length === 1 ? 'copy' : 'copies'} of ${d.keep.length === 1 ? fullLabel(d.keep[0]!) : `${d.keep.length} files`} in ${where(d.stage.map((c) => c.location))}. Move ${listWords(d.stage.map((c) => clip(c.name)), 4)} (${size}) to the To Delete folder on your Desktop and keep ${d.keep.length === 1 ? 'the original' : 'one of each'}?`;
    return { type: 'propose', stage: d.stage, keep: d.keep, summary: summary.length <= 280 ? summary : readBack(d.stage, d.keep, used, sel), label: `duplicates of ${subject}` };
  }

  // A version-relative choice ("all except the latest", "the oldest", "only 4.2") is about families that HAVE versions.
  if (sel && VERSION_RELATIVE.has(sel.kind) && fams.some((f) => f.members.length > 1)) fams = fams.filter((f) => f.members.length > 1);
  if (sel && (sel.kind === 'only_versions' || sel.kind === 'except_versions')) {
    const named = fams.filter((f) => f.members.some((c) => sel.versions.some((v) => versionMatches(c.parsed, v))));
    if (!named.length) {
      const listing = listWords(fams.slice(0, 3).map((f) => `${familyListing(f)} in ${where(f.locations)}`), 3);
      return { type: 'question', slot: 'which', line: `I didn't find version ${listWords(sel.versions)}. I found ${listing}. Which would you like to delete?` };
    }
    fams = named;
  }

  if (!sel) {
    if (fams.length === 1 && fams[0]!.members.length === 1) {
      const f = fams[0]!;
      return propose(f.members, [], fams, null, `${fullLabel(f.members[0]!)}`);
    }
    if (fams.length === 1) {
      const f = fams[0]!;
      const versioned = f.members.some((c) => c.parsed.versionText && !c.parsed.sequenceOnly);
      return { type: 'question', slot: 'which', line: `I found ${familyListing(f)} in ${where(f.locations)}. Which ${versioned ? 'version' : 'one'} would you like to delete? You can say all except the latest, the oldest one${versioned ? ', or a version number' : ', or the first, second, and so on'}.` };
    }
    const flat = fams.flatMap((f) => f.members);
    if (flat.length > MAX_STAGE_ITEMS * 2) return { type: 'too_many', line: tooMany(flat.length) };
    if (fams.every((f) => f.members.length === 1)) {
      return { type: 'question', slot: 'which', line: `I found ${flat.length} items matching ${subject}: ${listWords(flat.map((c) => fullLabel(c)), 5)}. Which ones? You can say all of them, or the first, second, and so on.` };
    }
    const kinds = [...new Set(fams.map((f) => f.kind))];
    const listing = listWords(fams.slice(0, 3).map((f) => `${familyListing(f)} in ${where(f.locations)}`), 3);
    const kindHint = kinds.length > 1 ? `, or just the ${kinds.map((k) => NOUN[k][1]).join(' or just the ')}` : '';
    return { type: 'question', slot: 'which', line: `${`I found ${listing}${fams.length > 3 ? `, and ${fams.length - 3} more groups` : ''}.`} Which would you like to delete? You can say all except the latest${kindHint}.` };
  }

  let stage: Candidate[] = [];
  let keep: Candidate[] = [];
  if (sel.kind === 'ordinal') {
    const flat = fams.flatMap((f) => f.members);
    const picked = sel.indexes.filter((i) => i >= 0 && i < flat.length).map((i) => flat[i]!);
    if (!picked.length) return { type: 'question', slot: 'which', line: `There are only ${flat.length}: ${listWords(flat.map((c) => fullLabel(c)), 5)}. Which ones?` };
    stage = picked;
    keep = flat.filter((c) => !picked.includes(c));
  } else {
    for (const f of fams) { const r = applyToFamily(f, sel); stage.push(...r.stage); keep.push(...r.keep); }
  }
  if (!stage.length) {
    if (fams.length === 1 && fams[0]!.members.length === 1) {
      const only = fams[0]!.members[0]!;
      const which = only.parsed.versionText && !only.parsed.sequenceOnly ? only.parsed.versionText : clip(only.name);
      return { type: 'nothing', line: `There's only one ${clip(fams[0]!.name, 40)} (${which}), so there's no older one to delete.` };
    }
    return { type: 'nothing', line: `That would keep everything I found (${listWords(keep.map((c) => fullLabel(c)), 4)}), so there's nothing to move.` };
  }
  if (stage.length > MAX_STAGE_ITEMS) return { type: 'too_many', line: tooMany(stage.length) };
  return propose(stage, keep, fams, sel, `${subject}`);
}

function tooMany(n: number): string {
  return `That's ${n} items, more than I'll move by voice at once. Narrow it down: name the folder, the version, or the kind of file.`;
}

function propose(stage: Candidate[], keep: Candidate[], fams: Family[], sel: Selection | null, label: string): PlanOutcome {
  const used = fams.filter((f) => f.members.some((c) => stage.includes(c) || keep.includes(c)));
  let summary = readBack(stage, keep, used, sel);
  if (summary.length > 280) {
    const size = formatBytes(total(stage), anyApprox(stage));
    summary = `Move ${stage.length} items (${size}) from ${where(stage.map((c) => c.location))} to the To Delete folder on your Desktop, starting with ${listWords(stage.map((c) => fullLabel(c)), 2)}${keep.length ? `, and keep ${keep.length}` : ''}?`;
  }
  return { type: 'propose', stage, keep, summary, label: label.replace(/[“”]/g, '') };
}
