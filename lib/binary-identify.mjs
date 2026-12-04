// lib/binary-identify.mjs — the Detect It Easy absorption (docs/absorption-die/): a clean-room,
// Kingmaker-native binary identifier for REA intake. Given a file's bytes it answers the three
// intake questions — what format is this, what made it (compiler/linker, with the in-file
// evidence named), and is it packed (and with what) — deterministically, in-process, without
// executing or loading the target.
//
// Clean-room discipline: the parsers are written from the public format specifications (ELF
// gABI, Microsoft PE/COFF + the documented Rich header layout, Apple's Mach-O / fat header
// layout) and the signatures from public format documentation plus the behavior observed in
// docs/absorption-die/01-behavior-spec.md. No DIE code, database, or assets are used. One
// pattern — the UPX stub banner — is a publicly documented artifact of the UPX packer itself
// (every UPX-packed file carries it); where it informed a signature it is logged with
// attribution in docs/absorption-die/05-sandbox-test-report.md, under DIE's MIT notice where
// DIE is concerned and UPX's own documentation where the banner is concerned.
//
// Safety: the input is an untrusted binary. Every read is bounds-checked; counts are capped;
// a malformed or truncated file degrades to a partial record with a note — it never throws,
// never loops unbounded, and never follows an offset outside the buffer.
import { createHash } from 'node:crypto';

export const BINARY_IDENTIFY_SCHEMA = 'kingmaker.k-office/binary-identify/1';
export const MAX_IDENTIFY_BYTES = 512 * 1024 * 1024;

const MAX_SECTIONS = 512;
const MAX_LOAD_COMMANDS = 256;
const MAX_FAT_ARCHS = 32;

/** Shannon entropy (bits/byte) of a byte range. */
export function shannonEntropy(buf, start = 0, end = buf.length) {
  const n = Math.max(0, Math.min(end, buf.length) - start);
  if (n === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = start; i < start + n; i++) counts[buf[i]]++;
  let h = 0;
  for (let i = 0; i < 256; i++) {
    if (!counts[i]) continue;
    const p = counts[i] / n;
    h -= p * Math.log2(p);
  }
  return Math.round(h * 100) / 100;
}

/** Find the first ASCII match of `re` in the buffer (as latin1 text), or null. Bounded scan. */
function findString(buf, re) {
  const text = buf.toString('latin1');
  const m = text.match(re);
  return m ? m[0] : null;
}
function findAllStrings(buf, re) {
  const text = buf.toString('latin1');
  return [...text.matchAll(re)].map((m) => m[0]);
}

// ---------------------------------------------------------------------------
// Bounds-checked readers. Each returns null outside the buffer — the parsers
// treat null as "the file ended here" and degrade, never throw.
// ---------------------------------------------------------------------------
const rd = {
  u8: (b, o) => (o >= 0 && o < b.length ? b[o] : null),
  u16le: (b, o) => (o >= 0 && o + 2 <= b.length ? b.readUInt16LE(o) : null),
  u16be: (b, o) => (o >= 0 && o + 2 <= b.length ? b.readUInt16BE(o) : null),
  u32le: (b, o) => (o >= 0 && o + 4 <= b.length ? b.readUInt32LE(o) : null),
  u32be: (b, o) => (o >= 0 && o + 4 <= b.length ? b.readUInt32BE(o) : null),
  u64le: (b, o) => (o >= 0 && o + 8 <= b.length ? Number(b.readBigUInt64LE(o)) : null),
  bytes: (b, o, n) => (o >= 0 && n >= 0 && o + n <= b.length ? b.subarray(o, o + n) : null),
  cstr: (b, o, max) => {
    if (o < 0 || o >= b.length) return null;
    const end = Math.min(b.length, o + max);
    let s = '';
    for (let i = o; i < end && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
    return s;
  },
};

const ELF_MACHINES = { 3: 'x86', 40: 'ARM', 62: 'x86-64', 183: 'AArch64', 243: 'RISC-V' };
const ELF_TYPES = { 1: 'relocatable', 2: 'executable', 3: 'shared object', 4: 'core' };

function parseElf(buf, rec) {
  const is64 = buf[4] === 2;
  const le = buf[5] !== 2;
  rec.format.name = is64 ? 'ELF64' : 'ELF32';
  rec.format.bits = is64 ? 64 : 32;
  rec.format.endian = le ? 'little' : 'big';
  const u16 = le ? rd.u16le : rd.u16be;
  const u32 = le ? rd.u32le : rd.u32be;
  const machine = u16(buf, 18);
  rec.format.arch = ELF_MACHINES[machine] ?? (machine == null ? null : `machine ${machine}`);
  const eType = u16(buf, 16);
  rec.format.type = ELF_TYPES[eType] ?? null;

  // Program headers (only to tell a PIE executable from a shared object).
  const phoff = is64 ? rd.u64le(buf, 32) : u32(buf, 28);
  const phentsize = u16(buf, is64 ? 54 : 42);
  const phnum = u16(buf, is64 ? 56 : 44);
  let hasInterp = false;
  if (phoff && phentsize && phnum && phnum <= 128) {
    for (let i = 0; i < phnum; i++) {
      const pType = (le ? rd.u32le : rd.u32be)(buf, phoff + i * phentsize);
      if (pType === 3) { hasInterp = true; break; } // PT_INTERP
      if (pType === null) break;
    }
  }
  if (eType === 3 && hasInterp) rec.format.type = 'pie executable';

  // Section headers → names, .comment, per-section entropy.
  const shoff = is64 ? rd.u64le(buf, 40) : u32(buf, 32);
  const shentsize = u16(buf, is64 ? 58 : 46);
  let shnum = u16(buf, is64 ? 60 : 48);
  const shstrndx = u16(buf, is64 ? 62 : 50);
  const sections = [];
  if (shoff && shoff >= buf.length && shnum) {
    rec.notes.push(`file truncated: the section header table at offset ${shoff} lies beyond the ${buf.length}-byte file — identification rests on the ELF header alone`);
  }
  if (shoff && shentsize && shnum !== null) {
    if (shnum === 0) { // extended numbering: real count in section 0's size field
      const s0size = is64 ? rd.u64le(buf, shoff + 32) : u32(buf, shoff + 20);
      shnum = s0size ?? 0;
    }
    shnum = Math.min(shnum, MAX_SECTIONS);
    const readSh = (i) => {
      const o = shoff + i * shentsize;
      if (is64) return { nameOff: rd.u32le(buf, o), off: rd.u64le(buf, o + 24), size: rd.u64le(buf, o + 32) };
      return { nameOff: u32(buf, o), off: u32(buf, o + 16), size: u32(buf, o + 20) };
    };
    const shstr = shstrndx != null && shstrndx < shnum ? readSh(shstrndx) : null;
    for (let i = 0; i < shnum; i++) {
      const sh = readSh(i);
      if (!sh || sh.off === null) continue;
      const name = shstr && shstr.off !== null && sh.nameOff !== null
        ? rd.cstr(buf, shstr.off + sh.nameOff, 64) : null;
      sections.push({ name, off: sh.off, size: sh.size ?? 0 });
    }
  }
  rec.sections = sections.map((s) => s.name).filter(Boolean);

  let maxSection = null;
  for (const s of sections) {
    if (s.size >= 256) {
      const e = shannonEntropy(buf, s.off, s.off + s.size);
      if (!maxSection || e > maxSection.entropy) maxSection = { name: s.name ?? '(unnamed)', entropy: e };
    }
  }
  rec.entropy.maxSection = maxSection;

  // --- signatures -----------------------------------------------------------
  // UPX: the packer's own stub banner + UPX! magic (publicly documented UPX artifacts).
  const upxId = findString(buf, /\$Id: UPX (\d+\.\d+)/);
  if (buf.includes(Buffer.from('$Info: This file is packed with the UPX executable packer')) || upxId) {
    rec.detections.push({
      type: 'packer', name: 'UPX', ...(upxId ? { version: upxId.match(/(\d+\.\d+)/)[1] } : {}),
      basis: 'UPX stub banner ("$Info: This file is packed with the UPX executable packer") and "$Id: UPX" version string in the file body',
      confidence: 'signature',
    });
    rec.packed = true;
    return; // a packer verdict replaces compiler claims (observed DIE behavior)
  }

  // Compiler from .comment (authored by the toolchain, verbatim in the file).
  const comment = sections.find((s) => s.name === '.comment');
  if (comment) {
    const text = rd.bytes(buf, comment.off, Math.min(comment.size, 65536))?.toString('latin1') ?? '';
    const gcc = text.match(/GCC: \(([^)]*)\) (\d+\.\d+\.\d+)/) || text.match(/GCC: .*?(\d+\.\d+\.\d+)/);
    if (gcc) rec.detections.push({ type: 'compiler', name: 'GCC', version: gcc[1].includes('.') && gcc[2] ? gcc[2] : gcc[1], basis: `ELF .comment section string "${gcc[0]}"`, confidence: 'signature' });
    const clang = text.match(/clang version (\d+\.\d+\.\d+)/);
    if (clang) rec.detections.push({ type: 'compiler', name: 'Clang', version: clang[1], basis: `ELF .comment section string "${clang[0]}"`, confidence: 'signature' });
  }
  // Rust: the compiler stamps its version string into the binary.
  const rust = findString(buf, /rustc version (\d+\.\d+\.\d+)/);
  if (rust && !rec.detections.some((d) => d.type === 'compiler' && d.name === 'Rust')) {
    rec.detections.push({ type: 'compiler', name: 'Rust', version: rust.match(/(\d+\.\d+\.\d+)/)[1], basis: `embedded string "${rust}"`, confidence: 'signature' });
  }
  // Go: the runtime's build stamp.
  const go = findString(buf, /go1\.\d+(?:\.\d+)?/);
  if (go && sections.some((s) => s.name && s.name.includes('go.buildid'))) {
    rec.detections.push({ type: 'compiler', name: 'Go', version: go.replace('go', ''), basis: `embedded Go version string "${go}" with a .note.go.buildid section present`, confidence: 'signature' });
  }
  // Library: the newest GLIBC_x.y version stamp the binary requires.
  const glibcs = findAllStrings(buf, /GLIBC_(\d+)\.(\d+)/g).map((s) => s.replace('GLIBC_', ''));
  if (glibcs.length) {
    const newest = glibcs.sort((a, b) => {
      const [a1, a2] = a.split('.').map(Number); const [b1, b2] = b.split('.').map(Number);
      return a1 - b1 || a2 - b2;
    }).at(-1);
    rec.detections.push({ type: 'library', name: 'GLIBC', version: newest, basis: `newest GLIBC_${newest} symbol-version requirement in the file`, confidence: 'signature' });
  }
}

const PE_MACHINES = { 0x14c: 'x86', 0x8664: 'x86-64', 0xaa64: 'ARM64', 0x1c0: 'ARM' };
// Rich-header compiler marketing versions: build → Visual Studio compiler version. Authored
// from public Rich-header documentation; deliberately limited to anchors verified against a
// real file in this belt's corpus (build 21022 = Visual C/C++ 15.00, VS2008 SP1). An unknown
// build still yields the family claim, with the raw build as its stated basis.
const RICH_COMPILER_VERSIONS = { 21022: '15.00' };
// The Visual Studio release year for a compiler version in the table above (same public
// Rich-header documentation; DIE reports this as a separate "Tool: Microsoft Visual Studio").
const RICH_VS_YEARS = { '15.00': '2008' };

function richHeader(buf, peOff) {
  // The Rich header sits in the DOS stub, before the PE signature: XOR-obfuscated records
  // between a "DanS" marker and a literal "Rich" + key. Layout is publicly documented.
  const richAt = buf.indexOf(Buffer.from('Rich'), 0x40);
  if (richAt < 0 || richAt + 8 > peOff + 4) return null;
  const key = rd.u32le(buf, richAt + 4);
  if (key === null) return null;
  let start = -1;
  for (let o = 0x40; o + 4 <= richAt; o += 4) {
    if ((rd.u32le(buf, o) ^ key) === 0x536e6144) { start = o; break; } // "DanS"
  }
  if (start < 0) return null;
  const builds = new Map();
  for (let o = start + 16; o + 8 <= richAt; o += 8) {
    const id = rd.u32le(buf, o) ^ key;
    const count = rd.u32le(buf, o + 4) ^ key;
    const build = id & 0xffff;
    if (build) builds.set(build, (builds.get(build) ?? 0) + (count || 0));
  }
  if (!builds.size) return null;
  const dominant = [...builds.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return { build: dominant };
}

function parsePe(buf, rec) {
  const peOff = rd.u32le(buf, 0x3c);
  if (peOff === null || peOff + 24 > buf.length || buf.toString('latin1', peOff, peOff + 4) !== 'PE\0\0') {
    rec.notes.push('MZ header present but the PE signature is missing or out of bounds');
    rec.format.name = 'Binary';
    rec.status = 'unknown';
    return;
  }
  const coff = peOff + 4;
  const machine = rd.u16le(buf, coff);
  const numSections = Math.min(rd.u16le(buf, coff + 2) ?? 0, MAX_SECTIONS);
  const optSize = rd.u16le(buf, coff + 16) ?? 0;
  const opt = coff + 20;
  const optMagic = rd.u16le(buf, opt);
  const is64 = optMagic === 0x20b;
  rec.format.name = is64 ? 'PE64' : 'PE32';
  rec.format.bits = is64 ? 64 : 32;
  rec.format.endian = 'little';
  rec.format.arch = PE_MACHINES[machine] ?? (machine == null ? null : `machine 0x${machine.toString(16)}`);
  const characteristics = rd.u16le(buf, coff + 18);
  rec.format.type = characteristics !== null && (characteristics & 0x2000) ? 'dynamic library' : 'executable';

  // Sections: names + the highest-entropy body section.
  const sections = [];
  const secOff = opt + optSize;
  for (let i = 0; i < numSections; i++) {
    const o = secOff + i * 40;
    const name = rd.cstr(buf, o, 8);
    const rawSize = rd.u32le(buf, o + 16);
    const rawPtr = rd.u32le(buf, o + 20);
    if (name === null || rawSize === null || rawPtr === null) continue;
    sections.push({ name, off: rawPtr, size: rawSize });
  }
  rec.sections = sections.map((s) => s.name);
  let maxSection = null;
  for (const s of sections) {
    if (s.size >= 256 && s.off + s.size <= buf.length) {
      const e = shannonEntropy(buf, s.off, s.off + s.size);
      if (!maxSection || e > maxSection.entropy) maxSection = { name: s.name, entropy: e };
    }
  }
  rec.entropy.maxSection = maxSection;

  // --- signatures -----------------------------------------------------------
  if (sections.some((s) => s.name === 'UPX0') || sections.some((s) => s.name === 'UPX1')) {
    const ver = findString(buf, /\$Id: UPX (\d+\.\d+)/);
    rec.detections.push({
      type: 'packer', name: 'UPX', ...(ver ? { version: ver.match(/(\d+\.\d+)/)[1] } : {}),
      basis: 'PE section names UPX0/UPX1 — the UPX packer\'s section layout',
      confidence: 'signature',
    });
    rec.packed = true;
    return;
  }
  const rich = richHeader(buf, peOff);
  const linkerMaj = rd.u8(buf, opt + 2);
  const linkerMin = rd.u8(buf, opt + 3);
  if (linkerMaj !== null && linkerMin !== null) {
    const minPadded = String(linkerMin).padStart(2, '0');
    rec.detections.push({
      type: 'linker', name: 'Microsoft Linker',
      version: rich ? `${linkerMaj}.${minPadded}.${rich.build}` : `${linkerMaj}.${minPadded}`,
      basis: rich
        ? `PE optional-header linker version ${linkerMaj}.${minPadded} with Rich-header build ${rich.build}`
        : `PE optional-header linker version ${linkerMaj}.${minPadded}`,
      confidence: 'structural',
    });
  }
  if (rich) {
    const known = RICH_COMPILER_VERSIONS[rich.build];
    rec.detections.push({
      type: 'compiler', name: 'Microsoft Visual C/C++',
      ...(known ? { version: `${known}.${rich.build}` } : {}),
      basis: `Rich header: the dominant tool component build is ${rich.build}${known ? ` (Visual C/C++ ${known})` : ''}`,
      confidence: known ? 'signature' : 'structural',
    });
    const vsYear = known ? RICH_VS_YEARS[known] : null;
    if (vsYear) {
      rec.detections.push({
        type: 'tool', name: 'Microsoft Visual Studio', version: vsYear,
        basis: `Rich header build ${rich.build} is the Visual Studio ${vsYear} toolset`,
        confidence: 'signature',
      });
    }
  }
}

const MACHO_CPUS = { 7: 'x86', 0x01000007: 'x86-64', 12: 'ARM', 0x0100000c: 'ARM64', 0x01000012: 'ARM64 (32-bit slice)' };
const MACHO_TYPES = { 2: 'executable', 6: 'dynamic library', 8: 'bundle', 11: 'dylib stub' };

function parseThinMachO(buf, off, rec) {
  const magic = rd.bytes(buf, off, 4);
  if (!magic) return false;
  const hex = magic.toString('hex');
  const is64 = hex === 'cffaedfe' || hex === 'feedfacf';
  const is32 = hex === 'cefaedfe' || hex === 'feedface';
  if (!is64 && !is32) return false;
  const le = hex.startsWith('cf') || hex.startsWith('ce');
  const u32 = le ? rd.u32le : rd.u32be;
  const cpu = u32(buf, off + 4);
  rec.format.arch = MACHO_CPUS[cpu] ?? (cpu == null ? rec.format.arch : `cputype ${cpu}`);
  const filetype = u32(buf, off + 12);
  rec.format.type = MACHO_TYPES[filetype] ?? rec.format.type;
  const ncmds = Math.min(u32(buf, off + 16) ?? 0, MAX_LOAD_COMMANDS);
  let lc = off + (is64 ? 32 : 28);
  const segments = [];
  for (let i = 0; i < ncmds; i++) {
    const cmd = u32(buf, lc);
    const cmdsize = u32(buf, lc + 4);
    if (cmd === null || !cmdsize || cmdsize < 8) break;
    if (cmd === 0x1 || cmd === 0x19) { // LC_SEGMENT / LC_SEGMENT_64
      const segname = rd.cstr(buf, lc + 8, 16);
      if (segname) segments.push(segname);
      if (segname === '__UPX') rec.notes.push('a __UPX segment is present');
    }
    if (cmd === 0x24 || cmd === 0x25) { // LC_VERSION_MIN_MACOSX / IPHONEOS
      const v = u32(buf, lc + 8);
      if (v) rec.notes.push(`minimum OS version stamp: ${(v >> 16) & 0xffff}.${(v >> 8) & 0xff}.${v & 0xff}`);
    }
    lc += cmdsize;
  }
  if (segments.length) rec.sections = segments;
  return true;
}

function parseMachO(buf, rec) {
  const hex4 = buf.subarray(0, 4).toString('hex');
  const fat = hex4 === 'cafebabe' || hex4 === 'cafebabf' || hex4 === 'bebafeca';
  if (fat) {
    rec.format.name = 'Mach-O FAT';
    rec.format.endian = 'big';
    const n = Math.min(rd.u32be(buf, 4) ?? 0, MAX_FAT_ARCHS);
    const archs = [];
    const entrySize = hex4 === 'cafebabf' ? 32 : 20;
    for (let i = 0; i < n; i++) {
      const o = 8 + i * entrySize;
      const cpu = rd.u32be(buf, o);
      const sliceOff = rd.u32be(buf, o + 8);
      archs.push(MACHO_CPUS[cpu] ?? `cputype ${cpu}`);
      if (i === 0 && sliceOff !== null) { // describe the container from its first slice
        const slice = { format: {}, detections: [], sections: [], notes: [], entropy: {} };
        if (parseThinMachO(buf, sliceOff, slice)) {
          rec.format.type = slice.format.type ?? null;
          rec.sections = slice.sections ?? [];
        }
      }
    }
    rec.format.arch = archs.join(' + ');
    rec.format.bits = archs.some((a) => a.includes('64')) ? 64 : 32;
    rec.detections.push({
      type: 'converter', name: 'lipo',
      basis: 'multi-architecture fat header — fat binaries are assembled with Apple\'s lipo tool',
      confidence: 'structural',
    });
    return;
  }
  rec.format.name = 'Mach-O';
  parseThinMachO(buf, 0, rec);
  rec.format.bits = hex4 === 'cffaedfe' || hex4 === 'feedfacf' ? 64 : 32;
  rec.format.endian = hex4.startsWith('cf') || hex4.startsWith('ce') ? 'little' : 'big';
}

/**
 * Identify one binary from its bytes. Pure and total: any input produces a record.
 * `name` is carried for the record only (a filename is never trusted as evidence).
 */
export function identifyBinary(buf, { name = null } = {}) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf ?? '');
  const rec = {
    schema: BINARY_IDENTIFY_SCHEMA,
    file: { name, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex') },
    status: 'ok',
    format: { name: 'Binary', bits: null, endian: null, arch: null, type: null },
    detections: [],
    packed: false,
    sections: [],
    entropy: { overall: shannonEntropy(buf), maxSection: null },
    notes: [],
  };

  if (buf.length === 0) {
    rec.detections.push({ type: 'format', name: 'Empty file', basis: 'the file is zero bytes', confidence: 'structural' });
    return rec;
  }

  const head4 = buf.subarray(0, Math.min(4, buf.length)).toString('hex');
  try {
    if (buf.length >= 4 && buf[0] === 0x7f && buf.toString('latin1', 1, 4) === 'ELF') {
      rec.format.name = buf[4] === 2 ? 'ELF64' : 'ELF32';
      if (buf.length < 64) rec.notes.push(`header truncated at ${buf.length} bytes — identification rests on the ELF identification bytes alone`);
      else parseElf(buf, rec);
    } else if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
      parsePe(buf, rec);
    } else if (['cafebabe', 'cafebabf', 'bebafeca', 'cefaedfe', 'cffaedfe', 'feedface', 'feedfacf'].includes(head4)) {
      parseMachO(buf, rec);
    } else {
      // Not a known binary: DIE's answer for prose is "Plain text"; anything else stays unknown.
      const sample = buf.subarray(0, Math.min(buf.length, 8192));
      const printable = [...sample].filter((c) => c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127)).length;
      if (printable / sample.length > 0.95) {
        rec.detections.push({ type: 'format', name: 'Plain text', basis: 'over 95% printable characters in the sampled bytes, no binary magic present', confidence: 'heuristic' });
      } else {
        rec.status = 'unknown';
        rec.notes.push('no recognized binary format magic (ELF, PE, Mach-O) and not plain text');
      }
    }
  } catch {
    // A parser defect on hostile bytes must still answer — fail closed, say so.
    rec.status = 'unknown';
    rec.notes.push('the parser stopped on malformed structure; identification is partial');
  }
  if (rec.format.name === 'Binary' && rec.status === 'ok' && !rec.detections.length) rec.status = 'unknown';
  return rec;
}

/** The MCP-shaped tool definition, defined once here (its home module) per the registry's rule. */
export const BINARY_IDENTIFY_TOOL = Object.freeze({
  name: 'kingmaker_binary_identify',
  description: 'Identify one local binary file — format (ELF/PE/Mach-O), architecture, compiler and linker '
    + 'provenance, and whether a known packer (e.g. UPX) touched it — deterministically from the file\'s own '
    + 'bytes, for REA intake triage. Read-only: the target is never executed or modified, and every detection '
    + 'names the in-file evidence behind it.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path of the local file to identify.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { title: 'Binary identify (read-only)', readOnlyHint: true, openWorldHint: false },
});

/** The brain-manifest entry (lib/brain-manifest.mjs shape) for this tool — a read, never an execute. */
export const BINARY_IDENTIFY_BRAIN_ENTRY = Object.freeze({
  name: BINARY_IDENTIFY_TOOL.name,
  capability: 'binary:identify',
  description: BINARY_IDENTIFY_TOOL.description,
  inputSchema: BINARY_IDENTIFY_TOOL.inputSchema,
});

/**
 * The payload behind kingmaker_binary_identify: read the one named local file (bounded) and
 * identify its bytes. Refusals are records, never throws. `deps.readFile`/`deps.stat` are
 * injectable for tests.
 */
export async function binaryIdentifyToolResult(args = {}, deps = {}) {
  const path = args?.path;
  if (typeof path !== 'string' || !path) return { schema: BINARY_IDENTIFY_SCHEMA, status: 'refused', refusal: 'a path is required' };
  const stat = deps.stat ?? (await import('node:fs')).statSync;
  const readFile = deps.readFile ?? (await import('node:fs')).readFileSync;
  let st;
  try { st = stat(path); } catch { return { schema: BINARY_IDENTIFY_SCHEMA, status: 'refused', refusal: `not found: ${path}` }; }
  if (!st.isFile()) return { schema: BINARY_IDENTIFY_SCHEMA, status: 'refused', refusal: `not a regular file: ${path}` };
  if (st.size > MAX_IDENTIFY_BYTES) return { schema: BINARY_IDENTIFY_SCHEMA, status: 'refused', refusal: `too large to identify: ${st.size} bytes (cap ${MAX_IDENTIFY_BYTES})` };
  let bytes;
  try { bytes = readFile(path); } catch (e) { return { schema: BINARY_IDENTIFY_SCHEMA, status: 'refused', refusal: `unreadable: ${e.message}` }; }
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  return identifyBinary(bytes, { name });
}
