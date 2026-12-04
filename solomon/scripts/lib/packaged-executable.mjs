// One place that knows where electron-builder puts the UNPACKED Solomon app for
// each host, and which `npm run package:<os>` command produces it.
//
// electron-builder's unpacked output directory depends on platform AND arch:
//   darwin arm64  → <dist>/mac-arm64/<Product>.app/Contents/MacOS/<Product>
//   darwin x64    → <dist>/mac/<Product>.app/Contents/MacOS/<Product>
//   darwin univ.  → <dist>/mac-universal/<Product>.app/…
//   win32         → <dist>/win-unpacked/<Product>.exe          (win-<arch>-unpacked for non-x64)
//   linux         → <dist>/linux-unpacked/<build.linux.executableName>   (package.json: "solomon";
//                   linux-<arch>-unpacked for non-x64)
// Hard-coding "darwin → mac-arm64, everything else → win-unpacked/Solomon.exe"
// (the old behaviour of the smoke test, the reality gate and the packaged
// runtime utils) sent Linux and Intel-Mac hosts looking for a Windows .exe.
//
// Pure + injectable (platform, arch, existsSync) so every branch is testable on
// any host. SOLOMON_PACKAGED_EXECUTABLE overrides the resolved executable (e.g.
// a `--no-sandbox` wrapper when Electron must run as root in a container).

import { existsSync as fsExistsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function macUnpackedDirNames(arch) {
  if (arch === 'arm64') return ['mac-arm64', 'mac-universal', 'mac'];
  if (arch === 'x64') return ['mac', 'mac-universal', 'mac-arm64'];
  return ['mac-universal', 'mac-arm64', 'mac'];
}

/**
 * electron-builder names win/linux output `<os>-unpacked` for x64 (its default arch)
 * and `<os>-<arch>-unpacked` otherwise (getArchSuffix). Host arch first.
 */
export function unpackedDirNames(prefix, arch) {
  const plain = `${prefix}-unpacked`;
  if (!arch || arch === 'x64') return [plain];
  return [`${prefix}-${arch}-unpacked`, plain];
}

/** The `npm run …` command that produces the unpacked app on this host. */
export function packageCommandHint(platform, { fabrication = false } = {}) {
  if (platform === 'darwin') return fabrication ? 'npm run package:test:fabrication' : 'npm run package:mac';
  if (platform === 'win32') return fabrication ? 'npm run package:win:fabrication' : 'npm run package:win';
  if (platform === 'linux') return fabrication ? 'npm run package:test:fabrication' : 'npm run package:linux';
  return `(no packaging lane for ${platform})`;
}

/**
 * Resolve the unpacked packaged app for a platform/arch.
 * @returns {{ platform: string, arch: string, unpackedDirName: string, installDir: string,
 *   exePath: string, cwd: string, exists: boolean, candidates: string[], packageHint: string }}
 */
export function resolvePackagedExecutable(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const exists = options.existsSync ?? fsExistsSync;
  const env = options.env ?? process.env;
  const distDir = options.distDir;
  if (!distDir) throw new Error('resolvePackagedExecutable requires distDir');
  const productName = options.productName ?? 'Solomon';
  const linuxExecutableName = options.linuxExecutableName ?? 'solomon';
  const fabrication = Boolean(options.fabrication);
  const packageHint = packageCommandHint(platform, { fabrication });

  let layouts;
  if (platform === 'darwin') {
    layouts = macUnpackedDirNames(arch).map((dirName) => {
      const installDir = path.join(distDir, dirName, `${productName}.app`);
      const cwd = path.join(installDir, 'Contents', 'MacOS');
      return { unpackedDirName: dirName, installDir, cwd, exePath: path.join(cwd, productName) };
    });
  } else {
    const prefix = platform === 'win32' ? 'win' : 'linux';
    const exeName = platform === 'win32' ? `${productName}.exe` : linuxExecutableName;
    layouts = unpackedDirNames(prefix, arch).map((dirName) => {
      const installDir = path.join(distDir, dirName);
      return { unpackedDirName: dirName, installDir, cwd: installDir, exePath: path.join(installDir, exeName) };
    });
  }
  const found = layouts.find((layout) => exists(layout.exePath)) ?? null;
  const chosen = found ?? layouts[0];
  const override = String(env.SOLOMON_PACKAGED_EXECUTABLE ?? '').trim();
  return {
    platform,
    arch,
    ...chosen,
    ...(override ? { exePath: override } : {}),
    exists: override ? exists(override) : Boolean(found),
    candidates: layouts.map((layout) => layout.exePath),
    packageHint,
  };
}

/** Same as resolvePackagedExecutable, reading productName/executableName from <rootDir>/package.json. */
export function resolveRepoPackagedExecutable(rootDir, options = {}) {
  let pkg = {};
  try { pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')); } catch { /* defaults */ }
  const fabrication = Boolean(options.fabrication);
  const baseProduct = pkg.build?.productName ?? 'Solomon';
  return resolvePackagedExecutable({
    distDir: path.join(rootDir, 'desktop', fabrication ? 'dist-fabrication' : 'dist'),
    productName: fabrication ? `${baseProduct} Fabrication` : baseProduct,
    linuxExecutableName: pkg.build?.linux?.executableName ?? 'solomon',
    ...options,
  });
}

/** One-line explanation for a missing packaged app, naming the command that builds it. */
export function missingPackagedAppMessage(resolved) {
  return `packaged executable absent (${resolved.exePath}); build it on this host with \`${resolved.packageHint}\``;
}
