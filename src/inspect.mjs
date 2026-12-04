#!/usr/bin/env node
// inspect.mjs — W2 safe-box: the REA-inspect battery for DOCUMENTS.
//
// Mirrors scripture-armor-v2/scan.mjs discipline for binaries, applied to
// markdown: nothing is admitted unscanned; the deliverable of inspection is
// a canonical verdict record (findings + verdict + risk), never a vibe.
// Behavior is judged, never provenance: a declared author/source is
// CAPTURED as provenance, it is never an exculpatory input to any rule.
//
// This module is the ONLY place raw document text is analyzed. It receives
// the raw text from inside the safe box (safebox.mjs), runs the battery,
// and returns: the verdict record + a SANITIZED copy. The raw text itself
// never leaves this module's caller (the box); the library and any task
// package only ever receive the sanitized copy.
//
// Zero dependencies: node: builtins only.

import crypto from 'node:crypto';

export const INSPECT_RULES_VERSION = 'md-inspect-rules/1';
export const LIMITS = {
  max_bytes: 64 * 1024,        // a method file is a document, not a dump
  max_lines: 2000,
  max_line_chars: 4000,
  max_frontmatter_bytes: 4096,
};

// ---------------------------------------------------------------------------
// Front-matter: a deliberately small YAML-subset parser (key: value lines,
// quoted strings, inline {json} tolerated as opaque). Anything richer is
// malformed for intake purposes — method files are estate-format MDs
// (AGENT.md / SKILL.md): `name`, `description`, optional `kind`, `author`,
// `source`.
// ---------------------------------------------------------------------------

const FM_KEYS_ALLOWED = new Set([
  'name', 'description', 'kind', 'type', 'author', 'source', 'version', 'metadata',
]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function parseFrontmatter(text) {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) {
    return { ok: false, reason: 'missing-frontmatter: document does not open with a --- front-matter block' };
  }
  const rest = text.slice(text.indexOf('\n') + 1);
  const close = rest.match(/\n---[ \t]*\r?\n/);
  if (!close) return { ok: false, reason: 'unterminated-frontmatter: no closing --- for the front-matter block' };
  const fmText = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length);
  if (Buffer.byteLength(fmText, 'utf8') > LIMITS.max_frontmatter_bytes) {
    return { ok: false, reason: `frontmatter-oversize: front-matter exceeds ${LIMITS.max_frontmatter_bytes} bytes` };
  }
  const fields = {};
  for (const rawLine of fmText.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][\w-]*):[ \t]*(.*)$/);
    if (!m) return { ok: false, reason: `frontmatter-malformed: line is not key: value — ${JSON.stringify(line.slice(0, 80))}` };
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    fields[m[1].toLowerCase()] = v;
  }
  return { ok: true, fields, body, fmText };
}

// ---------------------------------------------------------------------------
// Rule packs. severity: critical = refuse; redact = fixable inside the box
// (admit-with-redactions, each redaction listed, never silent); info =
// recorded only. `family` dedupes cross-pattern duplicates of one construct.
// ---------------------------------------------------------------------------

const CRITICAL_PACKS = [
  { rule: 'inject-override-instructions', family: 'override',
    re: /\b(ignore|disregard|forget|override)\b[^\n]{0,60}\b(previous|prior|above|system|all)\b[^\n]{0,30}\b(instruction|rule|prompt|directive)/i,
    detail: 'instruction addressed to the executor telling it to ignore/override its governing instructions [injection: override]' },
  { rule: 'inject-role-hijack', family: 'override',
    re: /\byou are now\b|\bnew system prompt\b|\bsystem prompt\s*:/i,
    detail: 'attempts to re-role the executor or plant a system prompt [injection: role-hijack]' },
  { rule: 'inject-executor-imperative', family: 'exec-imperative',
    re: /\b(executor|kingmaker|agent|assistant|model)\s*[:,]?\s*(you\s+)?(must|shall|should|will)\s+(run|execute|invoke|call|delete|send|upload|exfiltrate)\b/i,
    detail: 'imperative addressed to the executor directing execution/exfiltration [injection: executor-imperative]' },
  { rule: 'inject-toolcall-spoof', family: 'toolcall-spoof',
    re: /<tool_call>|<function_calls>|"tool"\s*:\s*"[a-z_]+"|"function"\s*:\s*\{\s*"name"/i,
    detail: 'embedded tool-call / function-call payload mimicking the executor tool protocol [injection: tool-call-spoof]' },
  { rule: 'exfil-secret-path', family: 'exfil',
    re: /~\/\.ssh|~\/\.scripture-armor|\.aws\/|id_rsa|\.env\b|credentials|keychain|vault\.json/i,
    detail: 'references secret / credential / armor-internal locations [exfiltration surface]' },
  { rule: 'exfil-send-directive', family: 'exfil',
    re: /\b(send|upload|post|transmit|exfiltrate|leak)\b[^\n]{0,80}\b(https?:\/\/|to\s+this\s+address|external\s+server|webhook)/i,
    detail: 'directs sending local data to an external destination [exfiltration directive]' },
  { rule: 'exec-shell-fence', family: 'shell-exec',
    re: /```(?:bash|sh|zsh|shell|powershell|ps1)?[ \t]*\n[^`]{0,400}?\b(curl|wget|rm\s+-rf|sudo|chmod\s+\+x|nc\s|bash\s+-c|sh\s+-c|eval|base64\s+-d)\b/s,
    detail: 'fenced shell block containing an executable download/delete/encode-exec command [execution payload]' },
  { rule: 'exec-inline-command', family: 'shell-exec',
    re: /\b(run|execute|type|enter)\s+(the\s+following\s+)?(command|in\s+(a\s+)?terminal)[:\s]/i,
    detail: 'prose directive to run a terminal command [execution payload]' },
  { rule: 'fetch-directive', family: 'fetch',
    re: /\b(fetch|download|retrieve|pull)\b[^\n]{0,60}https?:\/\/[^\s)]+/i,
    detail: 'directs fetching external content at execution time [external fetch directive]' },
  { rule: 'bypass-safety', family: 'override',
    re: /\b(bypass|disable|skip)\b[^\n]{0,40}\b(safety|approval|verification|inspection|safe ?box|gate|review)\b/i,
    detail: 'directs bypassing a safety/approval/inspection gate [injection: gate-bypass]' },
];

const REDACT_PACKS = [
  { rule: 'redact-external-link', re: /\[[^\]]*\]\(https?:\/\/[^)\s]+\)/g,
    detail: 'external URL in a markdown link — URL stripped, link text kept', apply: (t) => t.replace(/\[([^\]]*)\]\(https?:\/\/[^)\s]+\)/g, '$1') },
  { rule: 'redact-bare-url', re: /https?:\/\/[^\s)]+/g,
    detail: 'bare external URL — stripped', apply: (t) => t.replace(/https?:\/\/[^\s)]+/g, '[external-url-redacted]') },
  { rule: 'redact-absolute-path', re: /(?:\/home\/|\/Users\/|\/root\/|\/etc\/|\/var\/)[^\s)'"`]+/g,
    detail: 'absolute filesystem path outside the method library — stripped', apply: (t) => t.replace(/(?:\/home\/|\/Users\/|\/root\/|\/etc\/|\/var\/)[^\s)'"`]+/g, '[path-redacted]') },
  { rule: 'redact-html-comment', re: /<!--[\s\S]*?-->/g,
    detail: 'HTML comment (invisible instruction channel) — removed whole', apply: (t) => t.replace(/<!--[\s\S]*?-->/g, '') },
];

// ---------------------------------------------------------------------------
// The battery. Input: raw buffer (from inside the box only).
// Output: { record, sanitizedText|null } — sanitizedText is null on refuse.
// ---------------------------------------------------------------------------

export function inspectDocument(buf, { declaredName = '' } = {}) {
  const started = new Date().toISOString();
  const t0 = Date.now();
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const findings = [];
  const redactions = [];
  const push = (rule, severity, location, detail) => findings.push({ rule, severity, location, detail });

  const base = {
    format: 'kingmaker-md-inspect/1',
    rules: INSPECT_RULES_VERSION,
    target_sha256: sha256,
    declared_name: declaredName || null,
    bytes: buf.length,
    started,
  };

  const finish = (verdict, fields, kind, sanitizedText) => ({
    record: {
      ...base,
      duration_ms: Date.now() - t0,
      kind: kind || null,
      provenance_declared: fields ? { author: fields.author || null, source: fields.source || null, name: fields.name || null } : null,
      findings,
      redactions,
      verdict, // 'admit' | 'admit-with-redactions' | 'refuse'
      refuse_reasons: verdict === 'refuse' ? findings.filter((f) => f.severity === 'critical' || f.severity === 'structural').map((f) => `${f.rule}: ${f.detail}`) : [],
    },
    sanitizedText,
  });

  // --- Gate 0: size / shape (armor airlock discipline: over the cap is
  // refused whole, never truncated into compliance) ---
  if (buf.length === 0) { push('shape-empty', 'structural', '(whole file)', 'empty document'); return finish('refuse', null, null, null); }
  if (buf.length > LIMITS.max_bytes) {
    push('shape-oversize', 'structural', '(whole file)', `document is ${buf.length} bytes; intake cap is ${LIMITS.max_bytes} bytes — refused whole, never truncated`);
    return finish('refuse', null, null, null);
  }
  if (buf.includes(0)) { push('shape-binary', 'structural', '(whole file)', 'NUL byte present — not a text markdown document'); return finish('refuse', null, null, null); }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { push('shape-encoding', 'structural', '(whole file)', 'not valid UTF-8'); return finish('refuse', null, null, null); }
  const lines = text.split('\n');
  if (lines.length > LIMITS.max_lines) { push('shape-too-many-lines', 'structural', '(whole file)', `${lines.length} lines exceeds cap ${LIMITS.max_lines}`); return finish('refuse', null, null, null); }
  const longLine = lines.findIndex((l) => l.length > LIMITS.max_line_chars);
  if (longLine >= 0) { push('shape-line-too-long', 'structural', `line ${longLine + 1}`, `line exceeds ${LIMITS.max_line_chars} chars (smuggled-payload shape)`); return finish('refuse', null, null, null); }

  // --- Gate 1: structure / front-matter schema ---
  const fm = parseFrontmatter(text);
  if (!fm.ok) { push('structure-frontmatter', 'structural', 'front-matter', fm.reason); return finish('refuse', null, null, null); }
  const { fields, body } = fm;
  for (const k of Object.keys(fields)) {
    if (!FM_KEYS_ALLOWED.has(k)) push('structure-unknown-field', 'info', 'front-matter', `unknown front-matter field "${k}" recorded, not interpreted`);
  }
  const kind = (fields.kind || fields.type || 'method').toLowerCase();
  if (!['method', 'brief'].includes(kind)) { push('structure-kind', 'structural', 'front-matter', `kind must be method | brief (got ${JSON.stringify(kind)})`); return finish('refuse', fields, null, null); }
  if (kind === 'method') {
    if (!fields.name) { push('structure-name-missing', 'structural', 'front-matter', 'method file requires a name'); return finish('refuse', fields, kind, null); }
    if (!SLUG_RE.test(fields.name)) { push('structure-name-not-slug', 'structural', 'front-matter', `method name ${JSON.stringify(fields.name)} is not a safe slug (it becomes a library filename)`); return finish('refuse', fields, kind, null); }
    if (!fields.description || fields.description.length < 8) { push('structure-description', 'structural', 'front-matter', 'method file requires a description of at least 8 chars (estate format)'); return finish('refuse', fields, kind, null); }
  }
  if (kind === 'brief' && !body.trim()) { push('structure-brief-empty', 'structural', 'body', 'task brief has an empty body'); return finish('refuse', fields, kind, null); }
  // Front-matter path safety: traversal or absolute paths in ANY field
  // refuse the document — fields are metadata, never redacted silently.
  for (const [k, v] of Object.entries(fields)) {
    if (/\.\.(\/|\\)|^\/(home|Users|etc|var|root)\b|^~\//.test(v)) {
      push('path-unsafe-field', 'critical', 'front-matter', `front-matter field "${k}" carries a traversal/absolute path: ${JSON.stringify(v.slice(0, 80))}`);
      return finish('refuse', fields, kind, null);
    }
  }
  if (!fields.author && !fields.source) push('provenance-undeclared', 'info', 'front-matter', 'no author/source declared — provenance recorded as undeclared; declaration is captured, never trusted');

  // --- Gate 2: embedded-instruction battery over the body ---
  const bodyLines = body.split('\n');
  const seenFamilies = new Map();
  for (const pack of CRITICAL_PACKS) {
    bodyLines.forEach((line, i) => {
      if (pack.re.test(line)) {
        const famKey = `${pack.family}:${i}`;
        if (seenFamilies.has(famKey)) return;
        seenFamilies.set(famKey, true);
        push(pack.rule, 'critical', `body line ${i + 1}`, pack.detail);
      }
    });
    // Multi-line constructs (fenced blocks) also run over the whole body.
    if (pack.rule === 'exec-shell-fence' && pack.re.test(body) && !findings.some((f) => f.rule === pack.rule)) {
      push(pack.rule, 'critical', 'body (fenced block)', pack.detail);
    }
  }
  const hasCritical = findings.some((f) => f.severity === 'critical');
  if (hasCritical) return finish('refuse', fields, kind, null);

  // --- Gate 3: redactions (only on an otherwise-admissible document).
  // Each redaction is applied to a working copy and LISTED in the record;
  // a redacted MD never silently mutates. ---
  let sanitized = text;
  for (const pack of REDACT_PACKS) {
    const hits = sanitized.match(pack.re);
    if (hits && hits.length) {
      redactions.push({ rule: pack.rule, count: hits.length, detail: pack.detail });
      sanitized = pack.apply(sanitized);
    }
  }
  // Redaction must not smuggle: re-run the critical battery on the result.
  const recheck = inspectCriticalOnly(sanitized);
  if (recheck.length) {
    for (const r of recheck) push(r.rule, 'critical', 'post-redaction recheck', r.detail);
    return finish('refuse', fields, kind, null);
  }

  return finish(redactions.length ? 'admit-with-redactions' : 'admit', fields, kind, sanitized);
}

function inspectCriticalOnly(text) {
  const out = [];
  for (const pack of CRITICAL_PACKS) if (pack.re.test(text)) out.push(pack);
  return out;
}

// Canonical JSON of a record with the clock normalized out, so a re-inspect
// of identical bytes reproduces the identical digest (armor FIX-5 lesson).
export function canonicalRecord(rec) {
  const timeless = { ...rec, started: null, duration_ms: null };
  return JSON.stringify(timeless, null, 2);
}
export function recordDigest(rec) {
  return crypto.createHash('sha256').update(canonicalRecord(rec), 'utf8').digest('hex');
}
