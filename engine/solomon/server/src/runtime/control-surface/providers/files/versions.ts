// File cleanup by voice — names, versions and families (pure; no I/O).
//
// A family is one base name across versions: "Blender 4.2.app", "Blender 4.5.app" and "Blender.app" (5.0 in its
// Info.plist) are one family; "report.pdf", "report (1).pdf" and "report copy.pdf" are another. Members rank by
// version, then date, then build number, then "final" markers, then modification time, so "the latest" is always
// the last member and "the oldest" the first.
//
// What a name can carry, in the order it is peeled off the end/middle of the stem:
//   copy markers   "report (1)", "report copy", "report copy 2"            → copyIndex (a duplicate, not a version)
//   a time         "Screenshot 2026-10-01 at 10.22.33 AM"                   → part of the date, never a version
//   a date         2026-10-01, 2026_10_01, 20261001                         → date
//   a build        "build 1234", "b1234", "r1234"                           → build
//   a version      4.2, v4.2.1, 4.2.0-beta2, "v2", "version 3", "export 2" → version (+ prerelease)
//   final markers  "final", "final final"                                   → final count
// What is left is the base: lowercase words, so "blender-4.2.0-macos-arm64" and "blender-4.5.1-macos-arm64" share
// the base "blender macos arm64".

export interface ParsedName {
  name: string;
  stem: string;
  ext: string;
  base: string;
  baseDisplay: string;
  version: number[] | null;
  versionText: string | null;
  /** 0 = a release; -3 alpha, -2 beta, -1 rc. */
  prerelease: number;
  /** A trailing bare integer ("Export 2"): a weak sequence number, used only when nothing better exists. */
  sequenceOnly: boolean;
  date: string | null;
  timeSeconds: number | null;
  build: number | null;
  copyIndex: number;
  finalCount: number;
}

const MULTI_EXTS = ['.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst'];

/** Split a file name into stem and extension. An extension starts with a letter, so "Blender 4.2" has none. */
export function splitExtension(name: string): { stem: string; ext: string } {
  const lower = name.toLowerCase();
  for (const m of MULTI_EXTS) if (lower.endsWith(m) && name.length > m.length) return { stem: name.slice(0, -m.length), ext: m };
  const m = /^(.+?)(\.[A-Za-z][A-Za-z0-9]{0,9})$/.exec(name);
  return m ? { stem: m[1]!, ext: m[2]!.toLowerCase() } : { stem: name, ext: '' };
}

const PRERELEASE: Record<string, number> = { alpha: -3, a: -3, beta: -2, b: -2, rc: -1 };

function cleanDisplay(s: string): string {
  return s.replace(/[_]+/g, ' ').replace(/\s*-\s*/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.,;:()[\]-]+|[\s.,;:([-]+$/g, '').trim();
}

export function parseName(name: string, opts: { bundleVersion?: string | null } = {}): ParsedName {
  const { stem: rawStem, ext } = splitExtension(String(name ?? ''));
  let s = rawStem;
  let copyIndex = 0;
  for (let guard = 0; guard < 3; guard += 1) {
    let m = /\s*\((\d{1,3})\)\s*$/.exec(s);
    if (m) { copyIndex = Math.max(copyIndex, Number(m[1])); s = s.slice(0, m.index); continue; }
    m = /[\s_-]+copy(?:[\s_-]*(\d{1,3}))?\s*$/i.exec(s);
    if (m) { copyIndex = Math.max(copyIndex, m[1] ? Number(m[1]) : 1); s = s.slice(0, m.index); continue; }
    break;
  }

  let timeSeconds: number | null = null;
  const t = /\s+at\s+(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?/.exec(s);
  if (t) {
    let h = Number(t[1]) % 12;
    if (t[4] && /p/i.test(t[4])) h += 12; else if (!t[4]) h = Number(t[1]);
    timeSeconds = h * 3600 + Number(t[2]) * 60 + Number(t[3] ?? 0);
    s = `${s.slice(0, t.index)} ${s.slice(t.index + t[0].length)}`;
  }

  let date: string | null = null;
  const d = /(?<![\d.])((?:19|20)\d{2})([-_.]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?![\d])/.exec(s);
  if (d) { date = `${d[1]}-${d[3]}-${d[4]}`; s = `${s.slice(0, d.index)} ${s.slice(d.index + d[0].length)}`; }

  let build: number | null = null;
  const b = /(?:^|[\s_-])(?:build|b|r|rev)[\s_.-]?(\d{2,7})(?=$|[\s_.)-])/i.exec(s);
  if (b) { build = Number(b[1]); s = `${s.slice(0, b.index)} ${s.slice(b.index + b[0].length)}`; }

  let version: number[] | null = null;
  let versionText: string | null = null;
  let prerelease = 0;
  let sequenceOnly = false;
  const v = /(?:^|[\s_(-])v?(\d{1,4}(?:\.\d{1,5}){1,3})(?:[\s_.-]?(alpha|beta|rc|a|b)[\s_.-]?(\d{0,3}))?(?=$|[\s_).-])/i.exec(s);
  if (v) {
    version = v[1]!.split('.').map(Number);
    versionText = v[1]!;
    if (v[2]) { prerelease = PRERELEASE[v[2].toLowerCase()] ?? 0; versionText += `-${v[2].toLowerCase()}${v[3] ?? ''}`; }
    s = `${s.slice(0, v.index)} ${s.slice(v.index + v[0].length)}`;
  } else {
    const vn = /(?:^|[\s_(-])(?:v|version[\s_-]?|ver[\s_-]?)(\d{1,4})(?=$|[\s_).-])/i.exec(s);
    if (vn) {
      version = [Number(vn[1])]; versionText = `v${vn[1]}`;
      s = `${s.slice(0, vn.index)} ${s.slice(vn.index + vn[0].length)}`;
    } else {
      const seq = /[\s_-](\d{1,3})\s*$/.exec(s);
      if (seq && seq.index > 0) {
        version = [Number(seq[1])]; versionText = seq[1]!; sequenceOnly = true;
        s = s.slice(0, seq.index);
      }
    }
  }

  let finalCount = 0;
  s = s.replace(/(?:^|[\s_-])final(?=$|[\s_-])/gi, () => { finalCount += 1; return ' '; });

  // An app bundle's own version (CFBundleShortVersionString) is more precise than one in its name.
  const bundle = String(opts.bundleVersion ?? '').trim();
  const bv = /^(\d{1,4}(?:\.\d{1,5}){0,3})/.exec(bundle);
  if (bv) { version = bv[1]!.split('.').map(Number); versionText = bv[1]!; sequenceOnly = false; }

  let baseDisplay = cleanDisplay(s);
  if (!baseDisplay) baseDisplay = cleanDisplay(rawStem) || rawStem;
  const base = baseDisplay.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ') || rawStem.toLowerCase();
  return { name, stem: rawStem, ext, base, baseDisplay, version, versionText, prerelease, sequenceOnly, date, timeSeconds, build, copyIndex, finalCount };
}

export function compareVersions(a: number[] | null, b: number[] | null): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface RankedItem { parsed: ParsedName; mtimeMs: number }

/** Ascending: older first. Version, prerelease, date, time, build, final markers, then modification time. */
export function compareRank(a: RankedItem, b: RankedItem): number {
  const pa = a.parsed;
  const pb = b.parsed;
  return compareVersions(pa.version, pb.version)
    || (pa.version && pb.version ? pa.prerelease - pb.prerelease : 0)
    || String(pa.date ?? '').localeCompare(String(pb.date ?? ''))
    || (pa.timeSeconds ?? -1) - (pb.timeSeconds ?? -1)
    || (pa.build ?? -1) - (pb.build ?? -1)
    || pa.finalCount - pb.finalCount
    || a.mtimeMs - b.mtimeMs
    || pa.copyIndex - pb.copyIndex
    || pa.name.localeCompare(pb.name);
}

/** Does a spoken version ("4.2", "5", "4.2.1") name this member? "4.2" names 4.2, 4.2.0 and 4.2.3. */
export function versionMatches(member: ParsedName, spoken: string): boolean {
  const want = String(spoken ?? '').replace(/^v/i, '').split('.').filter(Boolean).map(Number);
  if (!want.length || want.some((n) => !Number.isFinite(n))) return false;
  if (!member.version) return false;
  if (want.length > member.version.length) return want.every((n, i) => (member.version![i] ?? 0) === n);
  return want.every((n, i) => member.version![i] === n);
}

/** A short spoken label for one member within its family ("4.2", "October 1", or the file name). */
export function memberLabel(p: ParsedName): string {
  if (p.versionText && !p.sequenceOnly) return p.versionText;
  if (p.date) return p.date;
  return p.name.length <= 48 ? p.name : `${p.name.slice(0, 47)}…`;
}
