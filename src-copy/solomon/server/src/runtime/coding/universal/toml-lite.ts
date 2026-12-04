/**
 * Solomon UNIVERSAL BUILDER — a small, dependency-free TOML reader for dependency manifests
 * (pyproject.toml, Cargo.toml, Pipfile).
 *
 * The licence re-scan must see EVERY dependency a built manifest declares, so it cannot rely on a
 * regex that stops at the first `]` (`"requests[socks]>=2"`) or that only knows one table shape
 * (`[dependencies.foo]`, `[target.'cfg(unix)'.dependencies]`, poetry groups, optional extras).
 * This parses the TOML structure properly — comments, table and array-of-table headers, dotted
 * and quoted keys, basic / literal / multi-line strings with escapes, nested multi-line arrays and
 * inline tables. Scalars that are not strings (numbers, booleans, dates) are kept as their raw
 * text: the scan only needs names. Malformed input throws TomlError, and the caller fails CLOSED
 * (an unreadable manifest is reported, never treated as "no dependencies").
 *
 * Tables are null-prototype objects, so a key named `__proto__` is just a key.
 */

export class TomlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TomlError';
  }
}

export type TomlValue = string | TomlValue[] | TomlTable;
export interface TomlTable { [key: string]: TomlValue }

const newTable = (): TomlTable => Object.create(null) as TomlTable;
export const isTomlTable = (value: unknown): value is TomlTable => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (table: TomlTable, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

/** Parse a TOML document. Throws TomlError on malformed input. */
export function parseToml(text: string): TomlTable {
  const src = String(text ?? '').replace(/^﻿/, '');
  const n = src.length;
  let i = 0;
  const root = newTable();
  let current = root;
  // Tables created implicitly by a dotted key / header path may later be defined explicitly once.
  const explicit = new Set<TomlTable>();

  const fail = (message: string): never => {
    const line = src.slice(0, i).split('\n').length;
    throw new TomlError(`${message} (line ${line})`);
  };
  const skipWs = (): void => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i += 1; };
  const skipComment = (): void => { if (src[i] === '#') while (i < n && src[i] !== '\n') i += 1; };
  const skipBlank = (): void => {
    for (;;) {
      skipWs();
      if (src[i] === '#') skipComment();
      else if (src[i] === '\n' || src[i] === '\r') i += 1;
      else return;
    }
  };

  const escape = (): string => {
    const c = src[i + 1];
    i += 2;
    switch (c) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'e': return '\x1b';
      case '"': return '"';
      case '\\': return '\\';
      case 'u':
      case 'U': {
        const len = c === 'u' ? 4 : 8;
        const hex = src.slice(i, i + len);
        if (hex.length !== len || !/^[0-9a-fA-F]+$/.test(hex)) fail('bad unicode escape');
        i += len;
        const code = parseInt(hex, 16);
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('bad unicode scalar');
        return String.fromCodePoint(code);
      }
      default:
        return fail(`bad escape \\${c ?? ''}`);
    }
  };

  const basicString = (): string => {
    if (src.startsWith('"""', i)) {
      i += 3;
      if (src[i] === '\r' && src[i + 1] === '\n') i += 2;
      else if (src[i] === '\n') i += 1;
      let out = '';
      while (i < n) {
        if (src.startsWith('"""', i)) {
          let q = 3;
          while (src[i + q] === '"' && q < 5) q += 1;
          out += '"'.repeat(q - 3);
          i += q;
          return out;
        }
        if (src[i] === '\\') {
          let j = i + 1;
          while (src[j] === ' ' || src[j] === '\t') j += 1;
          if (src[j] === '\n' || (src[j] === '\r' && src[j + 1] === '\n')) {
            i = j;
            while (i < n && /\s/.test(src[i])) i += 1;
            continue;
          }
          out += escape();
          continue;
        }
        out += src[i];
        i += 1;
      }
      return fail('unterminated multi-line string');
    }
    i += 1;
    let out = '';
    while (i < n) {
      const c = src[i];
      if (c === '"') { i += 1; return out; }
      if (c === '\n') fail('newline inside a string');
      if (c === '\\') { out += escape(); continue; }
      out += c;
      i += 1;
    }
    return fail('unterminated string');
  };

  const literalString = (): string => {
    if (src.startsWith("'''", i)) {
      i += 3;
      if (src[i] === '\r' && src[i + 1] === '\n') i += 2;
      else if (src[i] === '\n') i += 1;
      const end = src.indexOf("'''", i);
      if (end < 0) fail('unterminated multi-line literal string');
      let close = end;
      while (src[close + 3] === "'" && close - end < 2) close += 1;
      const out = src.slice(i, close);
      i = close + 3;
      return out;
    }
    i += 1;
    const end = src.indexOf("'", i);
    const nl = src.indexOf('\n', i);
    if (end < 0 || (nl >= 0 && nl < end)) fail('unterminated literal string');
    const out = src.slice(i, end);
    i = end + 1;
    return out;
  };

  const keyPart = (): string => {
    skipWs();
    if (src[i] === '"') return basicString();
    if (src[i] === "'") return literalString();
    const start = i;
    while (i < n && /[A-Za-z0-9_-]/.test(src[i])) i += 1;
    if (i === start) fail('expected a key');
    return src.slice(start, i);
  };
  const key = (): string[] => {
    const parts = [keyPart()];
    for (;;) {
      skipWs();
      if (src[i] !== '.') return parts;
      i += 1;
      parts.push(keyPart());
    }
  };

  const assign = (table: TomlTable, path: string[], value: TomlValue): void => {
    let t = table;
    for (const part of path.slice(0, -1)) {
      if (!own(t, part)) t[part] = newTable();
      const next = t[part];
      if (!isTomlTable(next)) fail(`key "${part}" is already a value`);
      t = next as TomlTable;
    }
    const last = path[path.length - 1];
    if (own(t, last)) fail(`duplicate key "${last}"`);
    t[last] = value;
  };

  const array = (): TomlValue[] => {
    i += 1;
    const out: TomlValue[] = [];
    for (;;) {
      skipBlank();
      if (src[i] === ']') { i += 1; return out; }
      if (i >= n) fail('unterminated array');
      out.push(value());
      skipBlank();
      if (src[i] === ',') { i += 1; continue; }
      if (src[i] === ']') { i += 1; return out; }
      fail('expected "," or "]" in an array');
    }
  };
  const inlineTable = (): TomlTable => {
    i += 1;
    const out = newTable();
    skipBlank();
    if (src[i] === '}') { i += 1; return out; }
    for (;;) {
      skipBlank();
      const path = key();
      skipWs();
      if (src[i] !== '=') fail('expected "=" in an inline table');
      i += 1;
      assign(out, path, value());
      skipBlank();
      if (src[i] === ',') { i += 1; skipBlank(); if (src[i] === '}') { i += 1; return out; } continue; }
      if (src[i] === '}') { i += 1; return out; }
      fail('expected "," or "}" in an inline table');
    }
  };
  function value(): TomlValue {
    skipWs();
    const c = src[i];
    if (c === '"') return basicString();
    if (c === "'") return literalString();
    if (c === '[') return array();
    if (c === '{') return inlineTable();
    const start = i;
    while (i < n && !/[,\]}\n\r#]/.test(src[i])) i += 1;
    const raw = src.slice(start, i).trim();
    if (!raw) fail('expected a value');
    return raw;
  }

  for (;;) {
    skipBlank();
    if (i >= n) break;
    if (src[i] === '[') {
      const arrayTable = src[i + 1] === '[';
      i += arrayTable ? 2 : 1;
      const path = key();
      skipWs();
      if (arrayTable) {
        if (!src.startsWith(']]', i)) fail('expected "]]"');
        i += 2;
      } else {
        if (src[i] !== ']') fail('expected "]"');
        i += 1;
      }
      let t = root;
      for (const part of path.slice(0, -1)) {
        if (!own(t, part)) t[part] = newTable();
        let next = t[part];
        if (Array.isArray(next)) next = next[next.length - 1];
        if (!isTomlTable(next)) fail(`"${part}" is not a table`);
        t = next as TomlTable;
      }
      const last = path[path.length - 1];
      if (arrayTable) {
        if (!own(t, last)) t[last] = [];
        const list = t[last];
        if (!Array.isArray(list)) fail(`"${last}" is not an array of tables`);
        const entry = newTable();
        (list as TomlValue[]).push(entry);
        current = entry;
      } else {
        if (!own(t, last)) t[last] = newTable();
        const table = t[last];
        if (!isTomlTable(table)) fail(`"${last}" is not a table`);
        if (explicit.has(table as TomlTable)) fail(`table "${path.join('.')}" is defined twice`);
        explicit.add(table as TomlTable);
        current = table as TomlTable;
      }
    } else {
      const path = key();
      skipWs();
      if (src[i] !== '=') fail('expected "="');
      i += 1;
      assign(current, path, value());
    }
    skipWs();
    skipComment();
    if (i < n && src[i] !== '\n' && src[i] !== '\r') fail('expected the end of the line');
  }
  return root;
}
