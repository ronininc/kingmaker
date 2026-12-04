// Dependency-free ZIP writer (STORE method, no compression). Replaces the orchestrator's Python
// shutil.make_archive so the native forge pipeline emits a real, downloadable .zip without pulling an
// archiver dependency. Deterministic: fixed 1980-01-01 timestamps and no extra fields, so the same file
// set always produces byte-identical archive bytes (important for reproducible builds + stable hashes).
//
// STORE (not deflate) keeps this tiny and correct — the generated app is small HTML/JSON/MD, so the size
// win from compression isn't worth a hand-rolled deflate. crc32 comes from node:zlib (Node ≥22.2).
import { crc32 } from 'node:zlib';

export interface ZipEntry { path: string; contents: string }

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const VERSION = 20; // 2.0 — the minimum that supports the STORE method
const DOS_DATE_1980 = 0x0021; // 1980-01-01; DOS time 0. Fixed → deterministic archive.

/** Build a STORE-method ZIP archive from an in-memory file set. Returns the raw archive bytes. */
export function packageZip(entries: ZipEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.path);
    const data = enc.encode(entry.contents);
    const crc = crc32(data) >>> 0;

    const lfh = new DataView(new ArrayBuffer(30));
    lfh.setUint32(0, LOCAL_SIG, true);
    lfh.setUint16(4, VERSION, true);
    lfh.setUint16(6, 0, true); // flags
    lfh.setUint16(8, 0, true); // method = STORE
    lfh.setUint16(10, 0, true); // mod time
    lfh.setUint16(12, DOS_DATE_1980, true); // mod date
    lfh.setUint32(14, crc, true);
    lfh.setUint32(18, data.length, true); // compressed size (== uncompressed for STORE)
    lfh.setUint32(22, data.length, true); // uncompressed size
    lfh.setUint16(26, nameBytes.length, true);
    lfh.setUint16(28, 0, true); // extra length
    const lfhBytes = new Uint8Array(lfh.buffer);
    parts.push(lfhBytes, nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, CENTRAL_SIG, true);
    cd.setUint16(4, VERSION, true); // version made by
    cd.setUint16(6, VERSION, true); // version needed
    cd.setUint16(8, 0, true); // flags
    cd.setUint16(10, 0, true); // method = STORE
    cd.setUint16(12, 0, true); // mod time
    cd.setUint16(14, DOS_DATE_1980, true); // mod date
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint16(30, 0, true); // extra length
    cd.setUint16(32, 0, true); // comment length
    cd.setUint16(34, 0, true); // disk number
    cd.setUint16(36, 0, true); // internal attrs
    cd.setUint32(38, 0, true); // external attrs
    cd.setUint32(42, offset, true); // local header offset
    central.push(new Uint8Array(cd.buffer), nameBytes);

    offset += lfhBytes.length + nameBytes.length + data.length;
  }

  const centralStart = offset;
  const centralSize = central.reduce((n, c) => n + c.length, 0);

  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, EOCD_SIG, true);
  eocd.setUint16(4, 0, true); // disk number
  eocd.setUint16(6, 0, true); // central dir start disk
  eocd.setUint16(8, entries.length, true); // entries on this disk
  eocd.setUint16(10, entries.length, true); // total entries
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, centralStart, true);
  eocd.setUint16(20, 0, true); // comment length

  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const total = all.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const chunk of all) { out.set(chunk, p); p += chunk.length; }
  return out;
}
