/**
 * Solomon UNIVERSAL BUILDER — the builder owns a Rust crate's TARGET LAYOUT
 * (SOLOMON_UNIVERSAL_BUILDER.md §3.4: the model is never its own examiner).
 *
 * A Rust acceptance run names its test by cargo TARGET (`cargo test --test word_count`), not by file.
 * Cargo.toml decides which file that target is built from, and the model may write Cargo.toml (it
 * declares dependencies there). So a manifest that says
 *
 *     [[test]]
 *     name = "word_count"
 *     path = "checks/word_count.rs"
 *
 * would run the model's own test under the operator's target name while the operator's
 * tests/word_count.rs is never compiled — real runner output, a real pass, proving nothing. (An
 * explicit `[[test]]` of the same name replaces cargo's auto-discovered one even without
 * `autotests = false`.) Two checks keep the layout the builder's:
 *
 *   1. POLICY   (`cargoLayoutPolicyProblems`) — a Cargo.toml may not declare targets or turn target
 *               discovery off: no [[test]] / [[bin]] / [[example]] / [[bench]], no `auto*` switch other
 *               than `true`, no workspace members / default-members or `package.workspace`, and [lib]
 *               keeps only `path = "src/lib.rs"` (and `name`). A model write that breaks it is refused
 *               before it is applied; an on-disk manifest that breaks it was changed by code at run time.
 *   2. CARGO    (`cargoAcceptanceTargetProblems`) — cargo's OWN resolution (`cargo metadata --offline
 *               --no-deps`, run contained) must show every acceptance target exactly once, in this
 *               crate (the workspace root is the working copy), built from the operator's
 *               tests/<name>.rs. This is authoritative: it does not depend on this module reading TOML
 *               the way cargo does.
 */

import { realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isTomlTable, parseToml, type TomlTable } from './toml-lite.js';

/** Target arrays a Cargo.toml may not declare (the builder's layout: src/lib.rs + tests/*.rs, auto-discovered). */
const TARGET_ARRAYS = ['test', 'bin', 'example', 'bench'];
/** [lib] keys that do not change which file a target is built from or how it is tested. */
const LIB_ALLOWED = new Set(['path', 'name']);

/**
 * Why this Cargo.toml text takes the crate's target layout away from the builder (empty = it does
 * not). Unparseable text is a problem too (fail closed).
 */
export function cargoLayoutPolicyProblems(text: string): string[] {
  let doc: TomlTable;
  try {
    doc = parseToml(text);
  } catch (error) {
    return [`Cargo.toml could not be read (${error instanceof Error ? error.message : String(error)})`];
  }
  const problems: string[] = [];
  for (const key of TARGET_ARRAYS) {
    if (Object.prototype.hasOwnProperty.call(doc, key)) problems.push(`it declares [[${key}]] targets`);
  }
  const pkg = isTomlTable(doc.package) ? doc.package : null;
  for (const [key, value] of Object.entries(pkg ?? {})) {
    if (/^auto/.test(key) && String(value) !== 'true') problems.push(`it sets package.${key} = ${String(value)}`);
  }
  if (pkg && Object.prototype.hasOwnProperty.call(pkg, 'workspace')) problems.push('it points package.workspace at another workspace');
  // A [workspace] table as such (shared [workspace.dependencies], lints, metadata) changes no target; members /
  // default-members bring OTHER packages — and their test targets — into what `cargo test` builds and runs.
  if (doc.workspace !== undefined) {
    if (!isTomlTable(doc.workspace)) problems.push('its workspace entry is not a table');
    else for (const key of ['members', 'default-members']) if (Object.prototype.hasOwnProperty.call(doc.workspace, key)) problems.push(`it declares workspace.${key} (other packages' targets)`);
  }
  const lib = doc.lib;
  if (lib !== undefined) {
    if (!isTomlTable(lib)) problems.push('its [lib] is not a table');
    else {
      for (const key of Object.keys(lib)) if (!LIB_ALLOWED.has(key)) problems.push(`it sets lib.${key}`);
      if (lib.path !== undefined && lib.path !== 'src/lib.rs') problems.push(`it moves the library to ${String(lib.path)}`);
    }
  }
  return problems;
}

/** One target as cargo resolves it. */
export interface CargoTarget {
  name: string;
  kind: string[];
  srcPath: string;
}

export interface CargoPackageLayout {
  name: string;
  manifestPath: string;
  targets: CargoTarget[];
}

/** The crate's targets as `cargo metadata --no-deps` reports them (or why that could not be read). */
export type CargoLayout =
  | { ok: true; workspaceRoot: string; packages: CargoPackageLayout[] }
  | { ok: false; reason: string };

/** Parse `cargo metadata --format-version 1` JSON into the layout (fails closed on any unexpected shape). */
export function parseCargoMetadata(json: string): CargoLayout {
  let doc: unknown;
  try { doc = JSON.parse(json); } catch { return { ok: false, reason: 'cargo metadata printed something that is not JSON' }; }
  const d = doc as { workspace_root?: unknown; packages?: unknown };
  if (!d || typeof d.workspace_root !== 'string' || !Array.isArray(d.packages)) return { ok: false, reason: 'cargo metadata did not report a workspace root and packages' };
  const packages: CargoPackageLayout[] = [];
  for (const p of d.packages as Array<Record<string, unknown>>) {
    if (!p || typeof p.name !== 'string' || typeof p.manifest_path !== 'string' || !Array.isArray(p.targets)) return { ok: false, reason: 'cargo metadata reported a package in an unexpected shape' };
    const targets: CargoTarget[] = [];
    for (const t of p.targets as Array<Record<string, unknown>>) {
      if (!t || typeof t.name !== 'string' || typeof t.src_path !== 'string' || !Array.isArray(t.kind)) return { ok: false, reason: 'cargo metadata reported a target in an unexpected shape' };
      targets.push({ name: t.name, kind: (t.kind as unknown[]).map(String), srcPath: t.src_path });
    }
    packages.push({ name: p.name, manifestPath: p.manifest_path, targets });
  }
  return { ok: true, workspaceRoot: d.workspace_root, packages };
}

const real = (path: string): string | null => {
  try { return realpathSync(path); } catch { return null; }
};
const samePath = (a: string, b: string): boolean => resolve(a) === resolve(b) || (real(a) !== null && real(a) === real(b));
const shown = (copyPath: string, path: string): string => {
  const rel = relative(resolve(copyPath), resolve(path));
  return rel && !rel.startsWith('..') ? rel.split(sep).join('/') : path;
};

/** The cargo test-target names the operator's test files define (`tests/<name>.rs` → `<name>`). */
export function rustAcceptanceTargets(paths: string[]): string[] {
  return Array.from(new Set(paths.map((p) => /^tests\/([^/]+)\.rs$/.exec(p)?.[1]).filter((n): n is string => Boolean(n))));
}

/**
 * Where cargo's own layout departs from the builder's for these acceptance targets: each must exist
 * exactly once, as a test target of THIS crate (the workspace root is the working copy), built from
 * the operator's tests/<name>.rs. Empty = cargo will build and run the operator's files.
 */
export function cargoAcceptanceTargetProblems(layout: Extract<CargoLayout, { ok: true }>, copyPath: string, targets: string[]): string[] {
  const problems: string[] = [];
  if (!samePath(layout.workspaceRoot, copyPath)) problems.push(`cargo resolves the crate inside another workspace (${layout.workspaceRoot})`);
  const manifest = join(copyPath, 'Cargo.toml');
  for (const name of targets) {
    const expected = join(copyPath, 'tests', `${name}.rs`);
    const found = layout.packages.flatMap((p) => p.targets.filter((t) => t.name === name && t.kind.includes('test')).map((t) => ({ p, t })));
    if (found.length !== 1) {
      problems.push(`cargo resolves ${found.length} test targets named ${name} (expected exactly one, built from tests/${name}.rs)`);
      continue;
    }
    const { p, t } = found[0];
    if (!samePath(p.manifestPath, manifest)) problems.push(`test target ${name} belongs to ${shown(copyPath, p.manifestPath)}, not this crate`);
    else if (!samePath(t.srcPath, expected)) problems.push(`test target ${name} is built from ${shown(copyPath, t.srcPath)}, not the operator's tests/${name}.rs`);
  }
  return problems;
}
