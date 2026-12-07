const balanced = /^(?:please )?convert (-?\d{1,7}) (?:to|into) balanced ternary and show (?:the work|each (?:step|carry|remainder))[.!?]?$/i;

export const checksBalancedTernary = text => balanced.test(text);
export const conversionFormat = 'Respond with only compact JSON: {"digits":"balanced digits using T for -1","rows":[[dividend,quotient,balanced remainder]]}. Give every row, beginning with the input and ending at quotient zero. No prose.';

function validRow(row, dividend) {
  return Array.isArray(row) && row.length === 3 && row.every(Number.isSafeInteger) &&
    row[0] === dividend && Math.abs(row[2]) <= 1 && row[0] === 3 * row[1] + row[2];
}

export async function conductBalancedRows({ request, preamble, inferRow, record = () => {} }) {
  let dividend = Number(balanced.exec(request)?.[1]);
  if (!Number.isSafeInteger(dividend)) throw Error('Expected a balanced ternary request');
  const rows = [];
  do {
    let accepted;
    let feedback = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      const answer = await inferRow([
        preamble,
        `Compute just one row for dividend ${dividend}. Return JSON [dividend,quotient,remainder].`,
        'The remainder must be -1, 0, or 1. Dividend must equal three times quotient plus remainder.',
        feedback,
      ].filter(Boolean).join('\n'));
      let row;
      try { row = JSON.parse(answer); } catch { /* The next attempt receives the checker finding. */ }
      const ok = validRow(row, dividend);
      record({ index: rows.length + 1, dividend, attempt, answer, ok });
      if (ok) { accepted = row; break; }
      feedback = 'The last row did not satisfy the required shape or arithmetic. Recompute it.';
    }
    if (!accepted) throw Error(`Row ${rows.length + 1} exhausted its verification budget`);
    rows.push(accepted);
    dividend = accepted[1];
  } while (dividend !== 0 && rows.length < 20);
  const digits = rows.map(row => row[2] === -1 ? 'T' : String(row[2])).reverse().join('');
  return JSON.stringify({ digits, rows });
}

export function verifyBalancedTernary(request, answer) {
  const input = Number(balanced.exec(request)?.[1]);
  const failure = reason => ({ ok: false, kind: 'balanced-ternary-recomposition', reason });
  let result;
  try { result = JSON.parse(answer.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')); }
  catch { return failure('Expected a complete JSON result with digits and a row for each remainder'); }
  if (!/^(?:0|[1T][01T]*)$/.test(result?.digits ?? '') || !Array.isArray(result.rows)
      || result.rows.length !== result.digits.length || result.rows.length > 20) {
    return failure('Digits must be canonical 0, 1 or T, with one row per digit');
  }
  const low = [...result.digits].reverse().map(digit => digit === 'T' ? -1 : Number(digit));
  const value = [...result.digits].reduce((total, digit) => total * 3 + (digit === 'T' ? -1 : Number(digit)), 0);
  if (value !== input) return failure('Positional recomposition does not equal the input');
  let current = input;
  for (const [index, row] of result.rows.entries()) {
    if (!validRow(row, current) || row[2] !== low[index]) {
      return failure(`Row ${index + 1} fails dividend = 3 × quotient + balanced remainder; remainder 2 requires −1 and a carry`);
    }
    current = row[1];
  }
  if (current !== 0) return failure('The final quotient must be zero');
  return { ok: true, kind: 'balanced-ternary-recomposition', input, digits: result.digits, remainders: low, rows: result.rows };
}

export function formatVerifiedConversion(check) {
  const rows = check.rows.map(([dividend, quotient, remainder]) => `${dividend} = 3 × ${quotient} ${remainder < 0 ? '−' : '+'} ${Math.abs(remainder)}`);
  return [...rows, `Remainders, low digit first: ${check.remainders.join(', ')}. Result: ${check.digits} (T = −1).`].join('\n');
}
