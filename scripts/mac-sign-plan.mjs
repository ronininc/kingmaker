// What to sign inside a Mac app, in which order, so Apple will notarize it. Pure file reading: no signing happens here.
//
// Apple wants every program in the bundle signed with the Developer ID, a secure timestamp and the hardened runtime,
// including the ones inside frameworks. Code is sealed from the inside out: a bundle is signed after everything in it.
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

export const INSTALL_IDENTITY = 'Contents/MacOS/KingmakerInstallIdentity';
export const INSTALL_IDENTITY_ID = 'com.ronininc.solghost.install-identity';

/** 'program' (starts on its own, needs the entitlements), 'library' (loaded by one), or null when it is not Mac code. */
export function machKind(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(32);
    if (readSync(fd, head, 0, 32, 0) < 32) return null;
    const kindAt = (at) => {
      const h = Buffer.alloc(16);
      if (readSync(fd, h, 0, 16, at) < 16) return null;
      if (h.readUInt32LE(0) === 0xfeedfacf || h.readUInt32LE(0) === 0xfeedface) return h.readUInt32LE(12) === 2 ? 'program' : 'library';
      return null;
    };
    const magic = head.readUInt32BE(0);
    // A universal file starts with the same four bytes as a Java class; only a few architectures means Mac code.
    if (magic === 0xcafebabe) return head.readUInt32BE(4) > 0 && head.readUInt32BE(4) < 20 ? kindAt(head.readUInt32BE(16)) : null;
    if (magic === 0xcafebabf) return kindAt(Number(head.readBigUInt64BE(16)));
    return kindAt(0);
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

const isBundle = (name) => /\.(framework|app|xpc|appex)$/.test(name);

/** The program an .app names in its Info.plist. Signing that file signs the whole bundle, so it is left to the bundle. */
function mainProgram(app) {
  try { return /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8'))?.[1] ?? null; } catch { return null; }
}

/**
 * [{ path, kind: 'library'|'program'|'bundle'|'identity', entitlements }], in signing order; the app itself is last.
 * Links are never followed, so nothing is signed twice and nothing outside the app is touched.
 */
export function signPlan(app) {
  const files = [], bundles = [], skip = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), st = lstatSync(path);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (name.endsWith('.framework')) {
          const program = name.slice(0, -'.framework'.length), versions = join(path, 'Versions');
          const roots = existsSync(versions) ? readdirSync(versions).map((v) => join(versions, v)).filter((v) => lstatSync(v).isDirectory()) : [path];
          // A framework cut down to its library (some Python builds are) has no Info.plist: then only its files are signed.
          for (const root of roots.filter((r) => existsSync(join(r, 'Resources', 'Info.plist')))) { bundles.push({ path: root, kind: 'bundle', entitlements: false }); skip.add(join(root, program)); }
        } else if (isBundle(name)) {
          bundles.push({ path, kind: 'bundle', entitlements: true });
          const main = mainProgram(path);
          if (main) skip.add(join(path, 'Contents', 'MacOS', main));
        }
        walk(path);
      } else if (st.isFile()) {
        const kind = machKind(path);
        if (kind) files.push({ path, kind, entitlements: kind === 'program' });
      }
    }
  };
  const main = mainProgram(app);
  if (main) skip.add(join(app, 'Contents', 'MacOS', main));
  walk(app);
  const identity = join(app, ...INSTALL_IDENTITY.split('/'));
  const depth = (p) => p.split(sep).length;
  const inner = files.filter((f) => !skip.has(f.path)).map((f) => (f.path === identity ? { path: f.path, kind: 'identity', entitlements: false } : f));
  // A bundle is deeper than the one holding it, so deepest first is inside out.
  return [...inner.sort((a, b) => depth(b.path) - depth(a.path)), ...bundles.sort((a, b) => depth(b.path) - depth(a.path)), { path: app, kind: 'bundle', entitlements: true }];
}

/** codesign's argument lists for a plan. Neighbours that take the same options go in one call. */
export function signCommands(plan, { identity, entitlements, batch = 40 }) {
  if (!/^[0-9A-F]{40}$/i.test(String(identity ?? ''))) throw new Error('sign with the 40-character certificate fingerprint, not its name');
  const base = ['--force', '--sign', identity, '--timestamp', '--options', 'runtime'];
  const out = [];
  for (const item of plan) {
    const options = [...base, ...(item.entitlements ? ['--entitlements', entitlements] : []), ...(item.kind === 'identity' ? ['--identifier', INSTALL_IDENTITY_ID] : [])];
    const key = options.join('\0'), last = out.at(-1);
    if (item.kind !== 'bundle' && last?.key === key && !last.bundle && last.paths.length < batch) last.paths.push(item.path);
    else out.push({ key, bundle: item.kind === 'bundle', options, paths: [item.path] });
  }
  return out.map(({ options, paths }) => [...options, ...paths]);
}

