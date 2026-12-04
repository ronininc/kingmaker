// The operator's own words inside a framed turn (pure, no imports). See plain-system-status.ts history (e9854b6).

/**
 * The operator's own words in a framed turn. A CRM's Ask Mia (orosolu-crm scripts/mia-dock.mjs) sends
 * "[Orosolu CRM — … talking to Mia …]\n<question>\n\nCRM facts you may use …:\n<facts>". Live 2026-10-09: the
 * facts block (lead "status" fields, the previous answer) matched the status grammar, so "What's two times two?"
 * got the connector summary again. Lane grammars read the question, not the frame or the facts.
 *
 * The bracketed header can span several lines: when the asker has saved answer preferences the dock appends
 * "\nHow <name> like answers: …" INSIDE the brackets, so the "]" closes on a later line. A header that never
 * closes (within MAX_HEADER_LINES) is not a frame, and the transcript is returned unchanged.
 */
const MAX_HEADER_LINES = 12;

/** Index of the first line after the leading bracketed frame header(s), or -1 when there is no frame. */
function frameBodyStart(lines: string[]): number {
  let i = 0;
  let sawHeader = false;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*$/.test(line)) { i += 1; continue; }
    if (!/^\s*\[/.test(line)) break;
    // Single-line header: "[ … ]".
    if (/\]\s*$/.test(line)) { sawHeader = true; i += 1; continue; }
    // Multi-line header: "[ …" … "… ]".
    let j = i + 1;
    while (j < lines.length && j - i < MAX_HEADER_LINES && !/\]\s*$/.test(lines[j]!)) j += 1;
    if (j >= lines.length || j - i >= MAX_HEADER_LINES) break; // never closed → not a frame
    sawHeader = true;
    i = j + 1;
  }
  return sawHeader ? i : -1;
}

/** True when the transcript opens with a bracketed frame header (a CRM dock turn). */
export function isFramedTurn(transcript: string): boolean {
  return frameBodyStart(String(transcript ?? '').replace(/\r/g, '').split('\n')) >= 0;
}

export function operatorUtterance(transcript: string): string {
  const raw = String(transcript ?? '');
  const lines = raw.replace(/\r/g, '').split('\n');
  if (lines.length === 1) return raw;
  let i = frameBodyStart(lines);
  if (i < 0) { i = 0; while (i < lines.length && /^\s*$/.test(lines[i]!)) i += 1; }
  const body: string[] = [];
  for (; i < lines.length; i += 1) {
    if (/^\s*$/.test(lines[i]!)) break;
    body.push(lines[i]!);
  }
  return body.join('\n').trim() || raw;
}
