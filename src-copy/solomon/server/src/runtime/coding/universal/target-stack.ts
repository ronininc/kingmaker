/**
 * Solomon UNIVERSAL BUILDER — the TargetStack registry (SOLOMON_UNIVERSAL_BUILDER.md §3.1 / §3.5).
 *
 * The old lane only knew three web shapes (`static_site | node_cli | full_stack_app`). A
 * TargetStack makes LANGUAGE first-class: each stack carries its scaffold, its file conventions,
 * the command that runs its tests, the command that lints / type-checks it, the sandbox profile
 * its commands run under, and the licence policy for anything it declares as a dependency.
 *
 * Toolchain presence is PROBED, never assumed: `probeToolchain` actually runs the compiler /
 * interpreter's version command and reports what answered. An absent toolchain is reported as
 * absent (and a build against it is BLOCKED) — nothing downstream is allowed to fake a run.
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export type StackId = 'node-js' | 'node-ts' | 'python' | 'go' | 'rust' | 'static-site';
export const STACK_IDS: StackId[] = ['node-js', 'node-ts', 'python', 'go', 'rust', 'static-site'];

export type StackLanguage = 'javascript' | 'typescript' | 'python' | 'go' | 'rust' | 'html';

/** The model-facing + validator-facing description of a stack. */
export interface TargetStack {
  id: StackId;
  language: StackLanguage;
  label: string;
  runtime: string;
  projectShape: 'library' | 'static-site';
  /** Executables this stack's commands may start (first token of any test/lint command). */
  executables: string[];
  /** Relative files written into a fresh project before any component is built. */
  scaffold(projectName: string): Array<{ path: string; content: string }>;
  conventions: {
    /** Where a component named `id` lives. */
    sourcePath(id: string): string;
    /** Where that component's operator acceptance test lives. */
    testPath(id: string): string;
    sourceExtensions: string[];
    /** Plain-language guidance for the coder model (replaces the node-only "Use ES modules"). */
    modelHint: string;
  };
  /**
   * Command (whitespace-separated, no shell) that runs only the given test files. `context.sources`
   * lists the component's own source plus the sources it depends on — stacks that compile a whole
   * package at once (Go) use it so one component's failing sibling cannot poison its proof.
   */
  testCommand(testFiles: string[], context?: { sources?: string[] }): string;
  /** Command that runs the whole suite. */
  suiteCommand: string;
  /** Lint / type-check step, run by the contained runner (see contained-runner.ts). */
  lint: { tool: string; description: string };
  /** Manifest that declares third-party dependencies (licence-gated). */
  dependencyManifest: string | null;
  sandbox: {
    /** 'node-permission' → node's --permission model confines fs reads/writes and child processes. */
    fsModel: 'node-permission' | 'tempdir-env-scrub';
    /** Extra scrubbed-env variables this toolchain needs (values resolved at run time). */
    envKeys: string[];
    /** Heavier compilers are serialised to fit an 8GB box. */
    memoryClass: 'light' | 'moderate' | 'heavy';
  };
  licencePolicy: {
    /** stdlib-only by default; a declared dependency must pass classifyCodeLicence. */
    default: 'stdlib-first';
    /** What the gate is protecting: shipping the result as a product. */
    gate: 'bundle-for-sale';
  };
}

const slug = (id: string): string => id.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'component';
const kebab = (id: string): string => id.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'component';

/** Go keywords + `main` (a `package main` is a command, not the library the scaffold declares). */
const GO_RESERVED = new Set(['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var', 'main']);
/** Rust keywords (strict, reserved, 2018+) and the names cargo refuses because they shadow a built-in crate. */
const RUST_RESERVED = new Set(['as', 'break', 'const', 'continue', 'crate', 'else', 'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'async', 'await', 'dyn', 'abstract', 'become', 'box', 'do', 'final', 'macro', 'override', 'priv', 'typeof', 'unsized', 'virtual', 'yield', 'try', 'gen', 'std', 'core', 'alloc', 'test', 'proc_macro', 'build']);

/**
 * The Go package (and module) name a project scaffolds as: a valid identifier, never a keyword.
 * `wc-lib` → `wclib`, `3d-viewer` → `app3dviewer`, `type` → `typepkg`. Operator test files use it.
 */
export function goPackageName(projectName: string): string {
  let name = slug(projectName).replace(/_/g, '');
  if (/^[0-9]/.test(name)) name = `app${name}`;
  if (GO_RESERVED.has(name)) name = `${name}pkg`;
  return name;
}

/**
 * The Rust crate name a project scaffolds as (what `use <crate>::...` names): never digit-leading,
 * never a keyword or a built-in crate. `wc-lib` → `wc_lib`, `3d-viewer` → `app_3d_viewer`, `type` → `type_crate`.
 */
export function rustCrateName(projectName: string): string {
  let name = slug(projectName);
  if (/^[0-9]/.test(name)) name = `app_${name}`;
  if (RUST_RESERVED.has(name)) name = `${name}_crate`;
  return name;
}

export const TARGET_STACKS: Record<StackId, TargetStack> = {
  'node-js': {
    id: 'node-js', language: 'javascript', label: 'Node.js (JavaScript, ES modules)', runtime: 'node', projectShape: 'library',
    executables: ['node'],
    scaffold: (name) => [
      { path: 'package.json', content: `${JSON.stringify({ name: kebab(name), version: '0.1.0', type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2)}\n` },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (node-js stack).\n` },
      { path: '.gitignore', content: 'node_modules/\n' },
    ],
    conventions: {
      sourcePath: (id) => `src/${kebab(id)}.js`,
      testPath: (id) => `test/${kebab(id)}.test.js`,
      sourceExtensions: ['.js', '.mjs'],
      modelHint: 'Language: JavaScript (Node.js, ES modules, `export function`). Standard library only.',
    },
    testCommand: (files) => `node --test ${files.join(' ')}`,
    suiteCommand: 'node --test',
    lint: { tool: 'node --check', description: 'Parses every source file with node --check (syntax).' },
    dependencyManifest: 'package.json',
    sandbox: { fsModel: 'node-permission', envKeys: [], memoryClass: 'light' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
  'node-ts': {
    id: 'node-ts', language: 'typescript', label: 'Node.js (TypeScript, type-stripped)', runtime: 'node', projectShape: 'library',
    executables: ['node'],
    scaffold: (name) => [
      { path: 'package.json', content: `${JSON.stringify({ name: kebab(name), version: '0.1.0', type: 'module', private: true, scripts: { test: 'node --experimental-strip-types --test' } }, null, 2)}\n` },
      { path: 'tsconfig.json', content: `${JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true } }, null, 2)}\n` },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (node-ts stack).\n` },
      { path: '.gitignore', content: 'node_modules/\n' },
    ],
    conventions: {
      sourcePath: (id) => `src/${kebab(id)}.ts`,
      testPath: (id) => `test/${kebab(id)}.test.ts`,
      sourceExtensions: ['.ts'],
      modelHint: 'Language: TypeScript for Node (ES modules, erasable type annotations only — no enums/namespaces, imports end in .ts). Standard library only.',
    },
    testCommand: (files) => `node --experimental-strip-types --test ${files.join(' ')}`,
    suiteCommand: 'node --experimental-strip-types --test',
    lint: { tool: 'tsc --noEmit', description: 'Type-checks the source files with the TypeScript compiler (strict).' },
    dependencyManifest: 'package.json',
    sandbox: { fsModel: 'node-permission', envKeys: [], memoryClass: 'light' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
  python: {
    id: 'python', language: 'python', label: 'Python 3 (stdlib, unittest)', runtime: 'python3', projectShape: 'library',
    executables: ['python3', 'ruff'],
    scaffold: (name) => [
      { path: 'pyproject.toml', content: `[project]\nname = "${kebab(name)}"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n` },
      { path: 'app/__init__.py', content: '' },
      { path: 'tests/__init__.py', content: '' },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (python stack).\n` },
      { path: '.gitignore', content: '__pycache__/\n*.pyc\n' },
    ],
    conventions: {
      sourcePath: (id) => `app/${slug(id)}.py`,
      testPath: (id) => `tests/test_${slug(id)}.py`,
      sourceExtensions: ['.py'],
      modelHint: 'Language: Python 3 (standard library only). Put the function in the module file named by the path; tests import it as `from app.<module> import <name>`.',
    },
    testCommand: (files) => `python3 -m unittest -v ${files.join(' ')}`,
    suiteCommand: 'python3 -m unittest discover -v -s tests -t .',
    lint: { tool: 'ast.parse (+ ruff when installed)', description: 'Parses every .py file with the stdlib ast module (no bytecode written); runs ruff check when ruff is installed.' },
    dependencyManifest: 'pyproject.toml',
    sandbox: { fsModel: 'tempdir-env-scrub', envKeys: ['PYTHONDONTWRITEBYTECODE', 'PYTHONNOUSERSITE'], memoryClass: 'light' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
  go: {
    id: 'go', language: 'go', label: 'Go (modules, go test)', runtime: 'go', projectShape: 'library',
    executables: ['go'],
    scaffold: (name) => [
      { path: 'go.mod', content: `module ${goPackageName(name)}\n\ngo 1.21\n` },
      { path: 'doc.go', content: `// Package ${goPackageName(name)} was built by Solomon's universal builder.\npackage ${goPackageName(name)}\n` },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (go stack).\n` },
    ],
    conventions: {
      sourcePath: (id) => `${slug(id)}.go`,
      testPath: (id) => `${slug(id)}_test.go`,
      sourceExtensions: ['.go'],
      modelHint: 'Language: Go (standard library only). Every file in the module root is the same package as doc.go; export functions with a capital letter.',
    },
    // With the component's files named, go compiles ONLY them (doc.go + its sources + its tests) as one
    // package, so a sibling component's still-failing test cannot break this component's compile.
    testCommand: (files, context) => (context?.sources?.length
      ? `go test -count=1 -p 1 -v ${Array.from(new Set(['doc.go', ...context.sources, ...files])).join(' ')}`
      : 'go test -count=1 -p 1 -v .'),
    // -v: each test's "--- PASS:" line is the evidence the contained runner reads a pass from.
    suiteCommand: 'go test -count=1 -p 1 -v ./...',
    lint: { tool: 'go vet', description: 'Runs go vet over the module (compiles and checks for suspicious constructs).' },
    dependencyManifest: 'go.mod',
    sandbox: { fsModel: 'tempdir-env-scrub', envKeys: ['GOCACHE', 'GOPATH', 'GOPROXY', 'GOTOOLCHAIN', 'GOTELEMETRY', 'CGO_ENABLED', 'GOFLAGS', 'GOMAXPROCS'], memoryClass: 'moderate' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
  rust: {
    id: 'rust', language: 'rust', label: 'Rust (cargo, offline)', runtime: 'cargo', projectShape: 'library',
    executables: ['cargo'],
    scaffold: (name) => [
      { path: 'Cargo.toml', content: `[package]\nname = "${rustCrateName(name)}"\nversion = "0.1.0"\nedition = "2021"\n\n[lib]\npath = "src/lib.rs"\n\n[dependencies]\n` },
      { path: 'src/lib.rs', content: '// Components are declared here as `pub mod <name>;` by the builder.\n' },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (rust stack).\n` },
      { path: '.gitignore', content: 'target/\n' },
    ],
    conventions: {
      sourcePath: (id) => `src/${slug(id)}.rs`,
      testPath: (id) => `tests/${slug(id)}.rs`,
      sourceExtensions: ['.rs'],
      modelHint: 'Language: Rust 2021 (standard library only). Write the module file named by the path with `pub fn`; src/lib.rs already declares it with `pub mod`.',
    },
    testCommand: (files) => `cargo test --offline --quiet ${files.map((f) => `--test ${f.replace(/^tests\//, '').replace(/\.rs$/, '')}`).join(' ')}`,
    suiteCommand: 'cargo test --offline --quiet',
    lint: { tool: 'cargo check', description: 'Type-checks the crate with cargo check --offline.' },
    dependencyManifest: 'Cargo.toml',
    sandbox: { fsModel: 'tempdir-env-scrub', envKeys: ['CARGO_HOME', 'CARGO_TARGET_DIR', 'CARGO_BUILD_JOBS', 'CARGO_NET_OFFLINE', 'RUSTUP_HOME'], memoryClass: 'heavy' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
  'static-site': {
    id: 'static-site', language: 'html', label: 'Static site (HTML/CSS/JS, no backend)', runtime: 'node', projectShape: 'static-site',
    executables: ['node'],
    scaffold: (name) => [
      { path: 'package.json', content: `${JSON.stringify({ name: kebab(name), version: '0.1.0', type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2)}\n` },
      { path: 'README.md', content: `# ${name}\n\nBuilt by Solomon's universal builder (static-site stack).\n` },
    ],
    conventions: {
      sourcePath: (id) => (id === 'index' ? 'site/index.html' : `site/${kebab(id)}.html`),
      testPath: (id) => `test/${kebab(id)}.test.js`,
      sourceExtensions: ['.html', '.css', '.js'],
      modelHint: 'Output: a static HTML page (no backend, no external CDN scripts). Include <!doctype html>, <title> and a viewport meta.',
    },
    testCommand: (files) => `node --test ${files.join(' ')}`,
    suiteCommand: 'node --test',
    lint: { tool: 'html structure check', description: 'Checks each page for a doctype, <html>, <title>, a viewport meta and no remote <script src>.' },
    // The scaffold writes a package.json, so a dependency the model adds there is licence-scanned like node's.
    dependencyManifest: 'package.json',
    sandbox: { fsModel: 'node-permission', envKeys: [], memoryClass: 'light' },
    licencePolicy: { default: 'stdlib-first', gate: 'bundle-for-sale' },
  },
};

export function getTargetStack(id: StackId): TargetStack {
  return TARGET_STACKS[id];
}

export function isStackId(value: unknown): value is StackId {
  return typeof value === 'string' && (STACK_IDS as string[]).includes(value);
}

// ── TOOLCHAIN PROBE ─────────────────────────────────────────────────────────

export interface ToolProbe {
  name: string;
  present: boolean;
  path: string | null;
  version: string | null;
  /** Why it is absent / what failed (null when present). */
  detail: string | null;
}

export interface ToolchainProbe {
  stack: StackId;
  /** TRUE only when every REQUIRED tool answered its version command. */
  present: boolean;
  required: ToolProbe[];
  /** Optional linters: absence downgrades lint to UNVERIFIED, never blocks. */
  optional: ToolProbe[];
  probedAt: string;
}

export interface ProbeOptions {
  /** Directories to search instead of PATH + conventional install locations (used to prove the absent case). */
  searchPath?: string[];
}

function searchDirs(options: ProbeOptions): string[] {
  if (options.searchPath) return options.searchPath;
  const fromPath = String(process.env.PATH ?? '').split(delimiter).filter(Boolean);
  // Conventional install locations a desktop user's toolchain lands in even when the server's PATH omits them.
  const conventional = [join(homedir(), '.cargo', 'bin'), '/usr/local/go/bin', join(homedir(), '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/bin'];
  return Array.from(new Set([...fromPath, ...conventional]));
}

/** Locate an executable by name in the search dirs. Absolute path, or null. */
export function resolveExecutable(name: string, options: ProbeOptions = {}): string | null {
  if (name === 'node' && !options.searchPath) return process.execPath;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of searchDirs(options)) {
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch { /* unreadable dir */ }
    }
  }
  return null;
}

/**
 * Run a version command WITHOUT blocking the event loop (a toolchain probe sits on every build's path, and a
 * cold rustup / go shim can take seconds). stdin ignored, 15 s hard timeout (SIGKILL), output bounded.
 */
function runVersionCommand(cmd: string, args: string[], env?: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string; error: string | null }> {
  return new Promise((resolve) => {
    let settled = false;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let timer: NodeJS.Timeout | null = null;
    const finish = (status: number | null, error: string | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), error });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true, ...(env ? { env } : {}) });
    } catch (e) {
      finish(null, e instanceof Error ? e.message : String(e));
      return;
    }
    timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(null, `spawn ${cmd} ETIMEDOUT`);
    }, 15_000);
    const take = (sink: Buffer[]) => (chunk: Buffer): void => { size += chunk.length; if (size <= 1024 * 1024) sink.push(chunk); };
    child.stdout?.on('data', take(out));
    child.stderr?.on('data', take(err));
    child.stdout?.on('error', () => { /* destroyed */ });
    child.stderr?.on('error', () => { /* destroyed */ });
    child.on('error', (e) => { if (child.pid === undefined) finish(null, e.message); });
    child.on('close', (code) => finish(code, null));
  });
}

async function probeTool(name: string, args: string[], options: ProbeOptions): Promise<ToolProbe> {
  const path = resolveExecutable(name, options);
  if (!path) return { name, present: false, path: null, version: null, detail: `${name} was not found on this machine.` };
  const run = await runVersionCommand(path, args, { PATH: [dirname(path), '/usr/bin', '/bin'].join(delimiter), HOME: homedir() });
  const text = `${run.stdout}\n${run.stderr}`.trim().split('\n').find((line) => line.trim()) ?? '';
  if (run.error || run.status !== 0 || !text) {
    return { name, present: false, path, version: null, detail: `${name} is at ${path} but its version command failed (${run.error ?? `exit ${run.status}`}).` };
  }
  return { name, present: true, path, version: text.trim().slice(0, 160), detail: null };
}

/** Resolve the TypeScript compiler this runtime ships with (used for node-ts type-checking). */
export function resolveTypeScriptCompiler(): string | null {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve('typescript/package.json');
    const tsc = join(dirname(pkg), 'lib', 'tsc.js');
    return existsSync(tsc) ? tsc : null;
  } catch {
    return null;
  }
}

/**
 * The directory holding `@types/node` beside the server (so a node-ts component that imports
 * `node:fs` type-checks the way it will run). Null when it is not installed — then only
 * builtin-free sources type-check, and the lint reason says so.
 */
export function resolveNodeTypeRoots(): { typeRoots: string; readDirs: string[] } | null {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve('@types/node/package.json');
    const typeRoots = dirname(dirname(pkg));
    const readDirs = [typeRoots];
    // @types/node references undici-types; grant read of it too when it is installed.
    try { readDirs.push(dirname(createRequire(pkg).resolve('undici-types/package.json'))); } catch { /* optional */ }
    return { typeRoots, readDirs };
  } catch {
    return null;
  }
}

async function probeTypeScript(): Promise<ToolProbe> {
  const tsc = resolveTypeScriptCompiler();
  if (!tsc) return { name: 'tsc', present: false, path: null, version: null, detail: 'The typescript package is not installed beside the server.' };
  const run = await runVersionCommand(process.execPath, [tsc, '--version']);
  const version = run.stdout.trim();
  return run.status === 0 && version
    ? { name: 'tsc', present: true, path: tsc, version, detail: null }
    : { name: 'tsc', present: false, path: tsc, version: null, detail: `tsc --version failed (exit ${run.status}).` };
}

/**
 * Actually run each required tool's version command. Nothing is inferred from a stack's name.
 * Asynchronous: the version commands run without blocking the server's event loop.
 */
export async function probeToolchain(stack: StackId, options: ProbeOptions = {}): Promise<ToolchainProbe> {
  const probedAt = new Date().toISOString();
  const node = (): Promise<ToolProbe> => probeTool('node', ['--version'], options);
  switch (stack) {
    case 'node-js':
    case 'static-site': {
      const required = [await node()];
      return { stack, present: required.every((t) => t.present), required, optional: [], probedAt };
    }
    case 'node-ts': {
      const required = [await node()];
      return { stack, present: required.every((t) => t.present), required, optional: [await probeTypeScript()], probedAt };
    }
    case 'python': {
      const required = [await probeTool('python3', ['--version'], options)];
      return { stack, present: required.every((t) => t.present), required, optional: [await probeTool('ruff', ['--version'], options)], probedAt };
    }
    case 'go': {
      const required = [await probeTool('go', ['version'], options)];
      return { stack, present: required.every((t) => t.present), required, optional: [], probedAt };
    }
    case 'rust': {
      const required = [await probeTool('cargo', ['--version'], options), await probeTool('rustc', ['--version'], options)];
      return { stack, present: required.every((t) => t.present), required, optional: [], probedAt };
    }
    default:
      return { stack, present: false, required: [], optional: [], probedAt };
  }
}

/** Probe every registered stack (the honest "what can this box build" answer), one stack at a time. */
export async function probeAllToolchains(options: ProbeOptions = {}): Promise<Record<StackId, ToolchainProbe>> {
  const out: Partial<Record<StackId, ToolchainProbe>> = {};
  for (const id of STACK_IDS) out[id] = await probeToolchain(id, options);
  return out as Record<StackId, ToolchainProbe>;
}
