/**
 * Solomon UNIVERSAL BUILDER — the post-build dependency re-scan (SOLOMON_UNIVERSAL_BUILDER.md §3.5).
 *
 * After a build, every dependency the BUILT manifest declares must have been licence-cleared by
 * the operator. The model writes the manifest, so the scan has to read every shape a manifest can
 * declare a dependency in, and it fails CLOSED: a manifest it cannot read (unparseable, a symlink,
 * a FIFO, oversized) or an entry it cannot name comes back as a `<...>` marker, which the builder
 * treats like any other undeclared dependency (the build cannot be COMPLETE until it is reviewed).
 *
 * A cleared NAME is not enough: a manifest can pull a different package in under a cleared name
 * (an npm alias `"left-pad": "npm:other@1"`, a go.mod `replace`, a Cargo `[patch]` / git / path
 * source, a PEP 508 direct URL, a custom package index). Every such SOURCE SUBSTITUTION is flagged
 * with a marker too, and so is a declaration the scan cannot see into (pyproject `dynamic`
 * dependencies, npm workspaces, cargo configuration inside the project).
 *
 *   node     package.json (node-js, node-ts, static-site): dependencies, devDependencies,
 *            optionalDependencies, peerDependencies, bundle(d)Dependencies; any spec that is not a
 *            plain registry range / tag (npm:, git, github, file:, link:, workspace:, URLs, paths —
 *            including `.` and `..` — local tarballs, user/repo) is flagged, as are overrides /
 *            resolutions / pnpm overrides and workspaces
 *   python   pyproject.toml: [project] dependencies + optional-dependencies (+ `dynamic` flagged),
 *            [dependency-groups], [tool.poetry] dependencies / dev-dependencies / group.*.dependencies
 *            (git / path / url / source specs and [[tool.poetry.source]] flagged), [tool.pdm]
 *            dev-dependencies (+ sources flagged), [tool.uv] dev-dependencies (+ sources / indexes
 *            flagged); requirements*.txt / *.in at the root and in requirements/ (includes,
 *            editables, direct URLs and index options flagged); Pipfile [packages] / [dev-packages]
 *            (+ non-PyPI sources and git / path specs flagged); a setup.py / setup.cfg that declares
 *            requirements is flagged for manual review; PEP 508 `name @ url` is flagged everywhere
 *   go       go.mod require lines and blocks; every replace directive and a go.work are flagged
 *   rust     Cargo.toml: [dependencies] / [dev-dependencies] / [build-dependencies] in every form
 *            (`name = "1"`, inline tables, `[dependencies.name]`, `package = "renamed"`), the same
 *            under every [target.<cfg>], and [workspace.dependencies]; git / path / registry sources,
 *            [patch.*], [replace] and a .cargo/config(.toml) in the project are flagged, and so is a
 *            manifest that declares its own targets (cargo-layout.ts)
 *
 * Build-system requirements (pyproject [build-system] requires) are build tooling that is not
 * shipped inside the product, and are not scanned.
 */

import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { cargoLayoutPolicyProblems } from './cargo-layout.js';
import { readRegularFile } from './contained-runner.js';
import { getTargetStack, type StackId } from './target-stack.js';
import { isTomlTable, parseToml, type TomlTable, type TomlValue } from './toml-lite.js';

/** PEP 503 normalised distribution name (`Flask_Login` → `flask-login`). */
export function normalizePythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** The distribution name at the start of a PEP 508 requirement (`requests[socks]>=2; python_version>"3"` → `requests`). */
function pep508Name(spec: string): string | null {
  const m = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/.exec(spec);
  return m ? normalizePythonName(m[1]) : null;
}

/** PEP 508 direct reference: `name @ https://...`, `name[extra] @ git+...` — a source that is not the index. */
const PEP508_DIRECT = /^\s*[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\s*(?:\[[^\]]*\])?\s*@/;

/** Names a dependency name is compared by (python names are PEP 503 normalised). */
export function normalizeDependencyName(stack: StackId, name: string): string {
  return stack === 'python' ? normalizePythonName(name) : name.toLowerCase();
}

const clip = (text: string, max = 80): string => (text.length > max ? `${text.slice(0, max)}…` : text);

const tableAt = (root: TomlTable, path: string[]): TomlTable | null => {
  let t: TomlValue = root;
  for (const part of path) {
    if (!isTomlTable(t) || !Object.prototype.hasOwnProperty.call(t, part)) return null;
    t = t[part];
  }
  return isTomlTable(t) ? t : null;
};

const valueAt = (root: TomlTable, path: string[]): TomlValue | undefined => {
  const parent = tableAt(root, path.slice(0, -1));
  const key = path[path.length - 1];
  return parent && Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
};

/** A TOML value that holds something (a non-empty table / array / string). */
const nonEmpty = (value: TomlValue | undefined): boolean =>
  value !== undefined && (Array.isArray(value) ? value.length > 0 : isTomlTable(value) ? Object.keys(value).length > 0 : String(value).trim() !== '');

function readToml(copyPath: string, file: string, names: Set<string>): TomlTable | null {
  if (!exists(copyPath, file)) return null;
  const text = readRegularFile(join(copyPath, file));
  if (text === null) { names.add(`<unreadable ${file}>`); return null; }
  try {
    return parseToml(text);
  } catch (error) {
    names.add(`<unparseable ${file}: ${error instanceof Error ? error.message : String(error)}>`);
    return null;
  }
}

function exists(copyPath: string, file: string): boolean {
  try { lstatSync(join(copyPath, file)); return true; } catch { return false; }
}

function addPep508List(value: TomlValue | undefined, where: string, names: Set<string>, self: string | null): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) { names.add(`<unrecognised ${where}>`); return; }
  for (const entry of value) {
    if (isTomlTable(entry) && typeof entry['include-group'] === 'string') continue; // PEP 735 group include
    if (typeof entry !== 'string') { names.add(`<unrecognised entry in ${where}>`); continue; }
    const name = pep508Name(entry);
    if (!name) { names.add(`<unrecognised requirement "${clip(entry, 60)}" in ${where}>`); continue; }
    if (PEP508_DIRECT.test(entry)) names.add(`<${where}: "${clip(entry)}" is a direct reference, not the package index>`);
    if (name !== self) names.add(name);
  }
}

function addGroupsOfLists(table: TomlTable | null, where: string, names: Set<string>, self: string | null): void {
  if (!table) return;
  for (const [group, list] of Object.entries(table)) addPep508List(list, `${where}.${group}`, names, self);
}

/**
 * Keys of a `name = spec` dependency table. `sourceKeys`: keys of an inline/sub-table spec that point
 * the dependency at another source (git, path, url, ...) — each is flagged.
 */
function addTableKeys(table: TomlTable | null, where: string, names: Set<string>, normalize: (n: string) => string, options: { skip?: string[]; sourceKeys?: string[]; allowedSourceValues?: Record<string, string[]> } = {}): void {
  if (!table) return;
  for (const [key, spec] of Object.entries(table)) {
    if (options.skip?.includes(key)) continue;
    // Cargo: `alias = { package = "real-name", ... }` depends on real-name.
    const renamed = isTomlTable(spec) && typeof spec.package === 'string' ? spec.package : key;
    names.add(normalize(renamed));
    if (!isTomlTable(spec)) continue;
    for (const sourceKey of options.sourceKeys ?? []) {
      if (!Object.prototype.hasOwnProperty.call(spec, sourceKey)) continue;
      const value = spec[sourceKey];
      if (typeof value === 'string' && options.allowedSourceValues?.[sourceKey]?.includes(value)) continue;
      names.add(`<${where}: "${key}" takes its source from ${sourceKey} = ${clip(JSON.stringify(value) ?? '', 60)}, not the default registry>`);
    }
  }
}

const REQUIREMENTS_FILE = /^requirements.*\.(?:txt|in)$/i;

function requirementsFiles(copyPath: string): string[] {
  const list = (dir: string, pattern: RegExp): string[] => {
    try { return readdirSync(join(copyPath, dir)).filter((f) => pattern.test(f)).sort().map((f) => (dir ? `${dir}/${f}` : f)); } catch { return []; }
  };
  return [...list('', REQUIREMENTS_FILE), ...list('requirements', /\.(?:txt|in)$/i)];
}

function scanRequirements(copyPath: string, file: string, names: Set<string>): void {
  const text = readRegularFile(join(copyPath, file));
  if (text === null) { names.add(`<unreadable ${file}>`); return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    if (/^(?:-r|--requirement|-c|--constraint|-e|--editable)\b/.test(line)) { names.add(`<${file}: "${clip(line)}" pulls requirements from elsewhere>`); continue; }
    // Another index can serve a different package under a cleared name (PyPI itself is not "another").
    const index = /^(?:-i|--index-url|--extra-index-url|-f|--find-links)(?:\s*=\s*|\s+)?(\S*)/.exec(line);
    if (index) {
      if (!PYPI_URLS.includes(index[1])) names.add(`<${file}: "${clip(line)}" installs from another package index>`);
      continue;
    }
    if (line.startsWith('-')) continue; // hash / binary-format / pre-release options: not dependencies or sources
    if (/:\/\/|^[./~]/.test(line) && !PEP508_DIRECT.test(line)) { names.add(`<${file}: direct reference "${clip(line)}">`); continue; }
    const name = pep508Name(line);
    if (!name) { names.add(`<${file}: unrecognised "${clip(line)}">`); continue; }
    if (PEP508_DIRECT.test(line)) names.add(`<${file}: "${clip(line)}" is a direct reference, not the package index>`);
    names.add(name);
  }
}

const PYPI_URLS = ['https://pypi.org/simple', 'https://pypi.org/simple/', 'https://pypi.python.org/simple', 'https://pypi.python.org/simple/'];

function scanPython(copyPath: string, names: Set<string>): void {
  const py = readToml(copyPath, 'pyproject.toml', names);
  if (py) {
    const project = tableAt(py, ['project']);
    const self = project && typeof project.name === 'string' ? normalizePythonName(project.name) : null;
    if (project) {
      addPep508List(project.dependencies, 'project.dependencies', names, self);
      const optional = project['optional-dependencies'];
      if (optional !== undefined && !isTomlTable(optional)) names.add('<unrecognised project.optional-dependencies>');
      addGroupsOfLists(isTomlTable(optional) ? optional : null, 'project.optional-dependencies', names, self);
      // `dynamic` dependencies are declared by the build backend (a file, a plugin): invisible to this scan.
      const dynamic = project.dynamic;
      if (dynamic !== undefined && !Array.isArray(dynamic)) names.add('<unrecognised project.dynamic>');
      for (const field of Array.isArray(dynamic) ? dynamic : []) {
        if (field === 'dependencies' || field === 'optional-dependencies') names.add(`<pyproject.toml: [project].dynamic declares ${field} outside the manifest (review manually)>`);
      }
    }
    addGroupsOfLists(tableAt(py, ['dependency-groups']), 'dependency-groups', names, self);
    const poetry = tableAt(py, ['tool', 'poetry']);
    if (poetry) {
      const sourceKeys = ['git', 'path', 'url', 'source'];
      addTableKeys(tableAt(poetry, ['dependencies']), 'tool.poetry.dependencies', names, normalizePythonName, { skip: ['python'], sourceKeys });
      addTableKeys(tableAt(poetry, ['dev-dependencies']), 'tool.poetry.dev-dependencies', names, normalizePythonName, { skip: ['python'], sourceKeys });
      const groups = tableAt(poetry, ['group']);
      for (const [group, body] of Object.entries(groups ?? {})) {
        if (isTomlTable(body)) addTableKeys(tableAt(body, ['dependencies']), `tool.poetry.group.${group}.dependencies`, names, normalizePythonName, { skip: ['python'], sourceKeys });
      }
      if (nonEmpty(poetry.source)) names.add('<pyproject.toml: [[tool.poetry.source]] installs from another package index>');
    }
    addGroupsOfLists(tableAt(py, ['tool', 'pdm', 'dev-dependencies']), 'tool.pdm.dev-dependencies', names, self);
    if (nonEmpty(valueAt(py, ['tool', 'pdm', 'source']))) names.add('<pyproject.toml: [[tool.pdm.source]] installs from another package index>');
    const uv = tableAt(py, ['tool', 'uv']);
    if (uv) {
      addPep508List(uv['dev-dependencies'], 'tool.uv.dev-dependencies', names, self);
      if (nonEmpty(uv.sources)) names.add(`<pyproject.toml: [tool.uv.sources] substitutes sources for ${isTomlTable(uv.sources) ? Object.keys(uv.sources).join(', ') : 'dependencies'}>`);
      for (const key of ['index', 'index-url', 'extra-index-url', 'find-links']) {
        if (nonEmpty(uv[key])) names.add(`<pyproject.toml: [tool.uv] ${key} installs from another package index>`);
      }
    }
  }

  const pipfile = readToml(copyPath, 'Pipfile', names);
  if (pipfile) {
    const options = { sourceKeys: ['git', 'path', 'file', 'editable', 'index'], allowedSourceValues: { index: ['pypi'] } };
    addTableKeys(tableAt(pipfile, ['packages']), 'Pipfile packages', names, normalizePythonName, options);
    addTableKeys(tableAt(pipfile, ['dev-packages']), 'Pipfile dev-packages', names, normalizePythonName, options);
    const sources = pipfile.source;
    for (const source of Array.isArray(sources) ? sources : sources === undefined ? [] : [sources]) {
      const url = isTomlTable(source) && typeof source.url === 'string' ? source.url : null;
      if (!url || !PYPI_URLS.includes(url)) names.add(`<Pipfile: [[source]] ${clip(url ?? 'without a url', 60)} is not PyPI>`);
    }
  }

  for (const file of requirementsFiles(copyPath)) scanRequirements(copyPath, file, names);

  for (const file of ['setup.py', 'setup.cfg']) {
    if (!exists(copyPath, file)) continue;
    const text = readRegularFile(join(copyPath, file));
    if (text === null) names.add(`<unreadable ${file}>`);
    else if (/\b(?:install_requires|extras_require|setup_requires|tests_require)\b/.test(text)) names.add(`<${file} declares requirements: review it manually>`);
  }
}

function scanRust(copyPath: string, names: Set<string>): void {
  // Cargo reads configuration from the project directory: it can replace sources, patch crates or set a wrapper.
  for (const file of ['.cargo/config.toml', '.cargo/config']) {
    if (exists(copyPath, file)) names.add(`<${file}: cargo configuration inside the project can substitute sources (review manually)>`);
  }
  const cargo = readToml(copyPath, 'Cargo.toml', names);
  if (!cargo) return;
  const lower = (n: string): string => n.toLowerCase();
  const sourceKeys = ['git', 'path', 'registry', 'registry-index'];
  const kinds = ['dependencies', 'dev-dependencies', 'build-dependencies', 'dev_dependencies', 'build_dependencies'];
  const addKinds = (table: TomlTable | null, where: string): void => {
    if (!table) return;
    for (const kind of kinds) {
      const deps = table[kind];
      if (deps === undefined) continue;
      if (!isTomlTable(deps)) { names.add(`<unrecognised Cargo.toml ${kind}>`); continue; }
      addTableKeys(deps, `Cargo.toml ${where}${kind}`, names, lower, { sourceKeys });
    }
  };
  addKinds(cargo, '');
  for (const [cfg, target] of Object.entries(tableAt(cargo, ['target']) ?? {})) if (isTomlTable(target)) addKinds(target, `target.${cfg}.`);
  addTableKeys(tableAt(cargo, ['workspace', 'dependencies']), 'Cargo.toml workspace.dependencies', names, lower, { sourceKeys });
  // [patch.<registry>] / [replace]: a different crate under a cleared name.
  for (const [registry, patches] of Object.entries(tableAt(cargo, ['patch']) ?? {})) {
    if (nonEmpty(patches)) names.add(`<Cargo.toml: [patch.${registry}] substitutes ${isTomlTable(patches) ? Object.keys(patches).join(', ') : 'crates'}>`);
  }
  if (nonEmpty(cargo.replace)) names.add(`<Cargo.toml: [replace] substitutes ${isTomlTable(cargo.replace) ? Object.keys(cargo.replace).join(', ') : 'crates'}>`);
  // Target layout (which file a test target is built from) is the builder's: the build refuses and restores
  // such manifests; one that still ends up here must be reviewed.
  const text = readRegularFile(join(copyPath, 'Cargo.toml'));
  for (const problem of text === null ? [] : cargoLayoutPolicyProblems(text)) names.add(`<Cargo.toml: ${problem} (the builder owns the crate's target layout)>`);
}

function scanGo(copyPath: string, names: Set<string>): void {
  // A go.work puts local modules in place of required ones.
  if (exists(copyPath, 'go.work')) names.add('<go.work: a Go workspace substitutes local modules (review manually)>');
  if (!exists(copyPath, 'go.mod')) return;
  const mod = readRegularFile(join(copyPath, 'go.mod'));
  if (mod === null) { names.add('<unreadable go.mod>'); return; }
  const text = mod.replace(/\/\/.*$/gm, '');
  for (const m of text.matchAll(/^\s*require\s+([^\s(]+)\s+v\S+/gm)) names.add(m[1]);
  for (const block of text.matchAll(/^\s*require\s*\(([\s\S]*?)\)/gm)) {
    for (const line of block[1].split('\n')) {
      const m = /^\s*(\S+)\s+v\S+/.exec(line);
      if (m) names.add(m[1]);
    }
  }
  // replace: a different module (or a local directory) under a cleared path.
  for (const m of text.matchAll(/^\s*replace\s+([^\s(].*?)\s*$/gm)) names.add(`<go.mod: replace ${clip(m[1])}>`);
  for (const block of text.matchAll(/^\s*replace\s*\(([\s\S]*?)\)/gm)) {
    for (const line of block[1].split('\n').map((l) => l.trim()).filter(Boolean)) names.add(`<go.mod: replace ${clip(line)}>`);
  }
}

/** The characters of a plain registry spec: a semver range or a dist-tag (no `:`, `/`, `@`, `#` or `\`). */
const NPM_PLAIN_SPEC = /^[\s\w.*^~<>=|+-]*$/;

/**
 * Is this spec one npm resolves from the registry? npm's own parser (npm-package-arg) reads a spec as a
 * local FILE / DIRECTORY when it starts with `.`, `~/`, `/`, `\` or a drive letter (so `.` and `..` are
 * directories), and as a local TARBALL when it ends in `.tgz` / `.tar` / `.tar.gz` — a source substitution
 * under the dependency's name, even though every character is "plain". Checked on the trimmed spec too.
 */
export function isPlainNpmRegistrySpec(spec: unknown): boolean {
  if (typeof spec !== 'string' || !NPM_PLAIN_SPEC.test(spec)) return false;
  // The tarball pattern is npm-package-arg's own (its `tar.gz` dot is unescaped, so it is the broader match).
  return [spec, spec.trim()].every((s) => !/^(?:\.|~[/\\]|[/\\]|[a-zA-Z]:)/.test(s) && !/[.](?:tgz|tar.gz|tar)$/i.test(s));
}

function scanNode(copyPath: string, names: Set<string>): void {
  if (!exists(copyPath, 'package.json')) return;
  const text = readRegularFile(join(copyPath, 'package.json'));
  if (text === null) { names.add('<unreadable package.json>'); return; }
  let pkg: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { names.add('<unrecognised package.json>'); return; }
    pkg = parsed as Record<string, unknown>;
  } catch { names.add('<unparseable package.json>'); return; }
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[key];
    if (deps === undefined) continue;
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) { names.add(`<unrecognised package.json ${key}>`); continue; }
    for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
      names.add(name);
      // `npm:other@1`, git / github / file: / link: / workspace: / URLs / paths (`.`, `..`, `./x`) / tarballs / user/repo:
      // another package or source under this name.
      if (!isPlainNpmRegistrySpec(spec)) names.add(`<package.json: ${key}.${name} = ${clip(JSON.stringify(spec) ?? String(spec), 60)} is not a plain registry version>`);
    }
  }
  for (const key of ['bundleDependencies', 'bundledDependencies']) {
    const deps = pkg[key];
    if (Array.isArray(deps)) deps.forEach((n) => names.add(String(n)));
  }
  // Overrides swap versions / sources for transitive dependencies; workspaces bring in manifests this scan does not read.
  for (const key of ['overrides', 'resolutions', 'patchedDependencies', 'workspaces']) {
    const value = pkg[key];
    if (value !== undefined && value !== null && (typeof value !== 'object' || Object.keys(value as object).length > 0)) names.add(`<package.json: "${key}" (review manually)>`);
  }
  const pnpm = pkg.pnpm;
  if (pnpm && typeof pnpm === 'object') {
    for (const key of ['overrides', 'patchedDependencies']) {
      const value = (pnpm as Record<string, unknown>)[key];
      if (value && typeof value === 'object' && Object.keys(value).length > 0) names.add(`<package.json: "pnpm.${key}" (review manually)>`);
    }
  }
}

/** Third-party dependency names a built project's manifest declares (plus `<...>` markers for what could not be read or substitutes a source). */
export function readManifestDependencies(stack: StackId, copyPath: string): string[] {
  const def = getTargetStack(stack);
  const names = new Set<string>();
  if (def.dependencyManifest === 'package.json') scanNode(copyPath, names);
  else if (stack === 'python') scanPython(copyPath, names);
  else if (stack === 'go') scanGo(copyPath, names);
  else if (stack === 'rust') scanRust(copyPath, names);
  return Array.from(names).sort();
}
