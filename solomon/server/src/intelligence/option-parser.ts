/**
 * option-parser.ts
 *
 * Shared structured option extraction utility.
 *
 * Handles all user-supplied option list formats:
 *   Numbered (line-per-item) : "1) text"  "1. text"  "(1) text"  "1: text"
 *                              "Option 1: text"  "Choice 2) text"
 *   Bulleted  (line-per-item) : "- text"  "• text"  "* text"  "– text"  "— text"
 *   Inline numbered (guarded) : "1) A  2) B  3) C" introduced by a colon or
 *                                starting at position 0 of the query
 *
 * Guarantees:
 *   - Each option is returned as a clean, independent string
 *   - Full option text is preserved (including commas, conjunctions)
 *   - Numbering and bullet artifacts are stripped
 *   - Multiple options are NEVER merged into one
 *   - A single option is NEVER split incorrectly
 *   - Prose numbers (e.g. "step 1. check X") do NOT produce false options
 */

// ─── Prefix patterns ─────────────────────────────────────────────────────────

/**
 * Matches a numbered-item prefix at the very start of a (trimmed) line.
 * Handles: 1)  1.  1:  (1)  Option 1:  Choice 2)  etc.
 * Does NOT match mid-line numbers like "see step 1." or "version 2.0".
 */
const NUM_PREFIX_RE =
  /^\s*(?:\(\d+\)\s+|\d+[.):-]\s+|(?:option|choice)\s+\d+[.):\s]+)\s*/i;

/**
 * Matches a bullet-point prefix at the very start of a (trimmed) line.
 * Handles: -  –  —  •  *
 */
const BULLET_PREFIX_RE = /^[-–—•*]\s+/;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Parse structured options from a raw query string.
 *
 * Tries in order:
 *   1. Numbered list  (multi-line, one item per line)
 *   2. Bulleted list  (multi-line, one item per line)
 *   3. Inline numbered list (only when guarded context is present)
 *
 * Returns an array of clean option strings.
 * Returns [] if no structured format is detected.
 */
export function parseStructuredOptions(query: string): string[] {
  const normalized = normalizeNewlines(query);

  const numbered = extractNumberedLines(normalized);
  if (numbered.length >= 2) return numbered;

  const bulleted = extractBulletLines(normalized);
  if (bulleted.length >= 2) return bulleted;

  const inline = extractInlineNumbered(normalized);
  if (inline.length >= 2) return inline;

  return [];
}

/**
 * Fast gate: returns true when the query contains 2+ structured option items.
 * Safe to call on lowercased strings (no case-sensitive structural patterns).
 * Used by intent classifier and diagnostic engine before running full extraction.
 */
export function hasStructuredOptions(query: string): boolean {
  const normalized = normalizeNewlines(query);
  const lines = normalized.split('\n').map(l => l.trim()).filter(l => l.length > 0);

  if (lines.filter(l => NUM_PREFIX_RE.test(l)).length >= 2) return true;
  if (lines.filter(l => BULLET_PREFIX_RE.test(l)).length >= 2) return true;

  // Inline: only count when guarded (colon-introduced or starts at position 0)
  const flat = normalized.replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (isGuardedInlineContext(flat)) {
    const hits = (flat.match(/\b\d+[.)]\s+\S/g) ?? []).length;
    if (hits >= 2) return true;
  }

  return false;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function normalizeNewlines(s: string): string {
  return s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Extract items from a numbered list where each item occupies its own line.
 * Only lines that START with a recognised numbered prefix are captured.
 * Non-prefixed lines (intro text, prose) are ignored.
 */
function extractNumberedLines(normalized: string): string[] {
  const lines = normalized.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const items: string[] = [];
  for (const line of lines) {
    if (NUM_PREFIX_RE.test(line)) {
      const clean = line.replace(NUM_PREFIX_RE, '').trim();
      if (clean.length > 2) items.push(clean);
    }
  }
  return items;
}

/**
 * Extract items from a bullet list where each item occupies its own line.
 */
function extractBulletLines(normalized: string): string[] {
  const lines = normalized.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const items: string[] = [];
  for (const line of lines) {
    if (BULLET_PREFIX_RE.test(line)) {
      const clean = line.replace(BULLET_PREFIX_RE, '').trim();
      if (clean.length > 2) items.push(clean);
    }
  }
  return items;
}

/**
 * Extract items from an inline numbered list: "1) A  2) B  3) C".
 *
 * Guarded: only runs when the numbered markers are contextually introduced
 * (immediately after a colon, or the query itself begins with a number).
 * This prevents mid-sentence prose numbers ("step 1. do X  step 2. do Y")
 * from being misidentified as option lists.
 */
function extractInlineNumbered(normalized: string): string[] {
  const flat = normalized.replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!isGuardedInlineContext(flat)) return [];

  const items: string[] = [];
  // Each item: "N) text" up to the next "N)" or end of string
  const pattern = /\b\d+[.)]\s+([A-Za-z].*?)(?=\s+\d+[.)]\s|\s*$)/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(flat)) !== null) {
    const clean = m[1].trim();
    if (clean.length > 2) items.push(clean);
  }
  return items;
}

/**
 * Returns true when the inline-numbered context is clearly intentional:
 *   - Query starts with "N) " (possibly after brief intro like "should we:")
 *   - OR a colon immediately precedes the first "1) " marker
 * This guard rejects prose patterns like "step 1. X  step 2. Y" and
 * compound labels like "section 1. …  section 2. …".
 */

/**
 * Words that form prose "LABEL N." compounds (e.g. "Step 1.", "Section 2.").
 * When one of these immediately precedes the first numbered marker, the
 * context is prose — NOT an option list.
 */
const PROSE_LABEL_RE =
  /\b(?:step|section|part|chapter|item|case|phase|stage|point|note|example|level|tier|round|task|action|rule|law|article|clause|requirement|objective|goal|milestone|sprint|epic|issue|ticket|version|release|revision)\s+$/i;

function isGuardedInlineContext(flat: string): boolean {
  // Query begins with a numbered item (possibly after brief intro ≤ 60 chars)
  const firstMarkerPos = flat.search(/\b1[.)]\s/);
  if (firstMarkerPos !== -1 && firstMarkerPos <= 60) {
    // Reject prose-label patterns: "Step 1.", "Section 1.", "Phase 1.", etc.
    const preceding = flat.slice(0, firstMarkerPos);
    if (PROSE_LABEL_RE.test(preceding)) {
      // Only override rejection when a colon explicitly introduces the list
      if (!/:\s*$/.test(preceding.trimEnd())) return false;
    }
    return true;
  }
  // A colon introduces the list: "choose one: 1) A  2) B"
  if (/:\s*\b\d+[.)]\s/.test(flat)) return true;
  return false;
}

