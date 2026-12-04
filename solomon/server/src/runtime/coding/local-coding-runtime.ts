/**
 * Solomon Local Coding Sovereignty — offline coding runtime.
 *
 * Every capability here runs on-device with NO external inference, NO provider
 * token, and NO network: repository discovery, symbol indexing, reference
 * search, dependency analysis, structural search, AST-based deterministic
 * refactoring, template/schema generation, local typechecking, patch/diff,
 * rollback, and proof-manifest generation. It uses only the TypeScript compiler
 * API (a vendored dependency), git, and the local filesystem.
 */

import * as ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, relative, extname, dirname } from 'node:path';

const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.godot', 'coverage']);

export interface RepositoryIndex {
  root: string;
  files: string[];
  fileCount: number;
}

export function discoverRepository(root: string): RepositoryIndex {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[] = [];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) walk(full);
      else if (SOURCE_EXT.has(extname(name))) files.push(full);
    }
  };
  walk(root);
  files.sort();
  return { root, files, fileCount: files.length };
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

export interface SymbolEntry {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'enum' | 'method';
  file: string;
  line: number;
  exported: boolean;
}

export function indexSymbols(index: RepositoryIndex): SymbolEntry[] {
  const symbols: SymbolEntry[] = [];
  for (const file of index.files) {
    if (!/\.tsx?$/.test(file)) continue;
    let sf: ts.SourceFile;
    try { sf = parse(file); } catch { continue; }
    const rel = relative(index.root, file);
    const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const isExported = (node: ts.Node) => Boolean((ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export));
    sf.forEachChild((node) => {
      if (ts.isFunctionDeclaration(node) && node.name) symbols.push({ name: node.name.text, kind: 'function', file: rel, line: lineOf(node), exported: isExported(node) });
      else if (ts.isClassDeclaration(node) && node.name) symbols.push({ name: node.name.text, kind: 'class', file: rel, line: lineOf(node), exported: isExported(node) });
      else if (ts.isInterfaceDeclaration(node)) symbols.push({ name: node.name.text, kind: 'interface', file: rel, line: lineOf(node), exported: isExported(node) });
      else if (ts.isTypeAliasDeclaration(node)) symbols.push({ name: node.name.text, kind: 'type', file: rel, line: lineOf(node), exported: isExported(node) });
      else if (ts.isEnumDeclaration(node)) symbols.push({ name: node.name.text, kind: 'enum', file: rel, line: lineOf(node), exported: isExported(node) });
      else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) symbols.push({ name: decl.name.text, kind: 'const', file: rel, line: lineOf(node), exported: isExported(node) });
        }
      }
    });
  }
  return symbols;
}

export interface ReferenceHit { file: string; line: number; column: number }

/** AST-based reference search — matches Identifier nodes, not raw text. */
export function findReferences(index: RepositoryIndex, symbolName: string): ReferenceHit[] {
  const hits: ReferenceHit[] = [];
  for (const file of index.files) {
    if (!/\.tsx?$/.test(file)) continue;
    let sf: ts.SourceFile;
    try { sf = parse(file); } catch { continue; }
    const rel = relative(index.root, file);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === symbolName) {
        const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push({ file: rel, line: lc.line + 1, column: lc.character + 1 });
      }
      node.forEachChild(visit);
    };
    visit(sf);
  }
  return hits;
}

export interface DependencyEdge { file: string; imports: string[] }

export function analyzeDependencies(index: RepositoryIndex): DependencyEdge[] {
  const edges: DependencyEdge[] = [];
  for (const file of index.files) {
    if (!/\.tsx?$/.test(file)) continue;
    let sf: ts.SourceFile;
    try { sf = parse(file); } catch { continue; }
    const imports: string[] = [];
    sf.forEachChild((node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    });
    edges.push({ file: relative(index.root, file), imports });
  }
  return edges;
}

export function structuralSearch(index: RepositoryIndex, kind: SymbolEntry['kind']): SymbolEntry[] {
  return indexSymbols(index).filter((s) => s.kind === kind);
}

// --- AST-based deterministic refactoring -----------------------------------

export interface RefactorOutcome { ok: boolean; text: string; edits: number; reason: string }

/** Rename every Identifier matching oldName in a file (AST-located edits). Deterministic. */
export function renameSymbolInSource(sourceText: string, oldName: string, newName: string, fileName = 'file.ts'): RefactorOutcome {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(newName)) return { ok: false, text: sourceText, edits: 0, reason: 'invalid new identifier' };
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  const ranges: Array<{ start: number; end: number }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === oldName) ranges.push({ start: node.getStart(sf), end: node.getEnd() });
    node.forEachChild(visit);
  };
  visit(sf);
  if (ranges.length === 0) return { ok: false, text: sourceText, edits: 0, reason: `symbol ${oldName} not found` };
  let text = sourceText;
  for (const r of ranges.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, r.start) + newName + text.slice(r.end);
  }
  return { ok: true, text, edits: ranges.length, reason: `renamed ${ranges.length} occurrence(s)` };
}

/** Add a field to an interface declaration (AST-located insertion). Deterministic. */
export function addInterfaceFieldInSource(sourceText: string, interfaceName: string, fieldName: string, fieldType: string, fileName = 'file.ts'): RefactorOutcome {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fieldName)) return { ok: false, text: sourceText, edits: 0, reason: 'invalid field name' };
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  let target: ts.InterfaceDeclaration | null = null;
  sf.forEachChild((node) => { if (ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) target = node; });
  if (!target) return { ok: false, text: sourceText, edits: 0, reason: `interface ${interfaceName} not found` };
  const iface = target as ts.InterfaceDeclaration;
  const insertPos = iface.members.length > 0 ? iface.members[iface.members.length - 1].getEnd() : iface.getEnd() - 1;
  const insertion = `\n  ${fieldName}: ${fieldType};`;
  const text = sourceText.slice(0, insertPos) + insertion + sourceText.slice(insertPos);
  return { ok: true, text, edits: 1, reason: `added field ${fieldName} to ${interfaceName}` };
}

/** Remove a field from an interface (AST-located deletion, incl. leading trivia). */
export function removeInterfaceFieldInSource(sourceText: string, interfaceName: string, fieldName: string, fileName = 'file.ts'): RefactorOutcome {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  let target: ts.InterfaceDeclaration | null = null;
  sf.forEachChild((node) => { if (ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) target = node; });
  if (!target) return { ok: false, text: sourceText, edits: 0, reason: `interface ${interfaceName} not found` };
  const member = (target as ts.InterfaceDeclaration).members.find((m) => m.name && ts.isIdentifier(m.name) && m.name.text === fieldName);
  if (!member) return { ok: false, text: sourceText, edits: 0, reason: `field ${fieldName} not found on ${interfaceName}` };
  const text = sourceText.slice(0, member.getFullStart()) + sourceText.slice(member.getEnd());
  return { ok: true, text, edits: 1, reason: `removed field ${fieldName} from ${interfaceName}` };
}

/** Add a named import (after the last existing import, else at the top). Idempotent. */
export function addImportInSource(sourceText: string, namedImport: string, moduleSpecifier: string, fileName = 'file.ts'): RefactorOutcome {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(namedImport)) return { ok: false, text: sourceText, edits: 0, reason: 'invalid import name' };
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  let lastImportEnd = -1;
  let alreadyPresent = false;
  sf.forEachChild((node) => {
    if (ts.isImportDeclaration(node)) {
      lastImportEnd = node.getEnd();
      const spec = node.moduleSpecifier;
      if (ts.isStringLiteral(spec) && spec.text === moduleSpecifier && node.getText(sf).includes(namedImport)) alreadyPresent = true;
    }
  });
  if (alreadyPresent) return { ok: false, text: sourceText, edits: 0, reason: `import ${namedImport} from ${moduleSpecifier} already present` };
  const stmt = `import { ${namedImport} } from '${moduleSpecifier}';`;
  const text = lastImportEnd >= 0
    ? sourceText.slice(0, lastImportEnd) + '\n' + stmt + sourceText.slice(lastImportEnd)
    : stmt + '\n' + sourceText;
  return { ok: true, text, edits: 1, reason: `added import ${namedImport} from ${moduleSpecifier}` };
}

/** Add a member to an enum (AST-located insertion). */
export function addEnumMemberInSource(sourceText: string, enumName: string, memberName: string, fileName = 'file.ts'): RefactorOutcome {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(memberName)) return { ok: false, text: sourceText, edits: 0, reason: 'invalid enum member' };
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  let target: ts.EnumDeclaration | null = null;
  sf.forEachChild((node) => { if (ts.isEnumDeclaration(node) && node.name.text === enumName) target = node; });
  if (!target) return { ok: false, text: sourceText, edits: 0, reason: `enum ${enumName} not found` };
  const en = target as ts.EnumDeclaration;
  if (en.members.some((m) => ts.isIdentifier(m.name) && m.name.text === memberName)) return { ok: false, text: sourceText, edits: 0, reason: `member ${memberName} already present` };
  const hasMembers = en.members.length > 0;
  const insertPos = hasMembers ? en.members[en.members.length - 1].getEnd() : en.getEnd() - 1;
  const insertion = `${hasMembers ? ',' : ''}\n  ${memberName}`;
  const text = sourceText.slice(0, insertPos) + insertion + sourceText.slice(insertPos);
  return { ok: true, text, edits: 1, reason: `added member ${memberName} to enum ${enumName}` };
}

// --- Deterministic + schema-derived generation -----------------------------

export function generateFromTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => (key in variables ? variables[key] : `{{${key}}}`));
}

/** Deterministic JSON-Schema (subset) → TypeScript interface. No model involved. */
export function generateInterfaceFromSchema(schema: Record<string, unknown>, typeName: string): string {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const tsType = (p: Record<string, unknown>): string => {
    switch (String(p.type)) {
      case 'string': return 'string';
      case 'number': case 'integer': return 'number';
      case 'boolean': return 'boolean';
      case 'array': return `${tsType((p.items ?? { type: 'unknown' }) as Record<string, unknown>)}[]`;
      case 'object': return 'Record<string, unknown>';
      default: return 'unknown';
    }
  };
  const lines = Object.entries(props).map(([k, p]) => `  ${k}${required.has(k) ? '' : '?'}: ${tsType(p)};`);
  return `export interface ${typeName} {\n${lines.join('\n')}\n}\n`;
}

// --- Local typechecking (offline) ------------------------------------------

export interface TypecheckResult { ok: boolean; diagnostics: string[] }

export function localTypecheck(files: string[]): TypecheckResult {
  const program = ts.createProgram(files, {
    noEmit: true,
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    types: [],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const messages = diagnostics.map((d) => {
    const text = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (d.file && d.start !== undefined) {
      const lc = d.file.getLineAndCharacterOfPosition(d.start);
      return `${relative(process.cwd(), d.file.fileName)}:${lc.line + 1}:${lc.character + 1} — ${text}`;
    }
    return text;
  });
  return { ok: messages.length === 0, diagnostics: messages };
}

// --- Git-backed patch / diff / rollback ------------------------------------

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function gitInit(root: string): void {
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'solomon@local']);
  git(root, ['config', 'user.name', 'Solomon Local']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'baseline']);
}

export function createPatch(root: string): string {
  git(root, ['add', '-A']);
  return git(root, ['diff', '--cached']);
}

export function rollback(root: string): void {
  git(root, ['reset', '-q', '--hard', 'HEAD']);
  git(root, ['clean', '-fdq']);
}

export function gitAvailable(): boolean {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

// --- Git-less snapshot fallback (patch/diff/rollback without git) -----------
// Deterministic transformation, patch, and rollback must not DEPEND on git.
// A filesystem snapshot provides the same capability using only fs.

export interface RepoSnapshot { root: string; files: Record<string, string> }

export function snapshotRepository(root: string): RepoSnapshot {
  const index = discoverRepository(root);
  const files: Record<string, string> = {};
  for (const f of index.files) files[relative(root, f)] = readFileSync(f, 'utf8');
  return { root, files };
}

/** Coarse but truthful unified diff of the working tree against a snapshot. */
export function snapshotDiff(root: string, snap: RepoSnapshot): string {
  const current = snapshotRepository(root).files;
  const paths = Array.from(new Set([...Object.keys(snap.files), ...Object.keys(current)])).sort();
  const out: string[] = [];
  for (const p of paths) {
    const before = snap.files[p];
    const after = current[p];
    if (before === undefined) { out.push(`+++ added ${p}`); for (const l of after.split('\n')) out.push(`+ ${l}`); }
    else if (after === undefined) { out.push(`--- removed ${p}`); for (const l of before.split('\n')) out.push(`- ${l}`); }
    else if (before !== after) {
      out.push(`~~~ modified ${p} (SNAPSHOT_DIFF)`);
      const b = before.split('\n');
      const a = after.split('\n');
      const max = Math.max(b.length, a.length);
      for (let i = 0; i < max; i += 1) {
        if (b[i] !== a[i]) {
          if (b[i] !== undefined) out.push(`- ${b[i]}`);
          if (a[i] !== undefined) out.push(`+ ${a[i]}`);
        }
      }
    }
  }
  return out.join('\n');
}

/** Restore the working tree to a snapshot: rewrite modified, delete created, recreate deleted. */
export function restoreSnapshot(root: string, snap: RepoSnapshot): void {
  const current = snapshotRepository(root).files;
  for (const p of Object.keys(current)) {
    if (!(p in snap.files)) { try { rmSync(join(root, p), { force: true }); } catch { /* best effort */ } }
  }
  for (const [p, content] of Object.entries(snap.files)) {
    const abs = join(root, p);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

// --- Proof manifest --------------------------------------------------------

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function fileHash(path: string): string {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent';
}

export function writeFile(path: string, content: string): void {
  writeFileSync(path, content);
}
