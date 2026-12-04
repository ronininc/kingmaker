// Text helpers shared by every projection module that writes SVG or HTML. Pure and deterministic:
// the same input is byte-identical output, which is what lets the tests compare two renders as strings.

/**
 * Round to at most 3 decimals and print without an exponent. Every coordinate that reaches an
 * attribute goes through here, so long digit runs (0.30000000000000004) never leak into output and
 * a one-ulp difference in the maths never changes a file. A non-finite value is a bug upstream, so it
 * throws instead of writing "NaN" into a drawing.
 */
export function svgNumber(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError(`projection: refusing to write a non-finite number (${n}) into SVG`);
  const r = Math.round(n * 1000) / 1000;
  return String(r === 0 ? 0 : r); // -0 prints "0"
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** "x,y x,y …" for a polygon / polyline `points` attribute. */
export function pointsAttr(points: ReadonlyArray<readonly [number, number]>): string {
  return points.map(([x, y]) => `${svgNumber(x)},${svgNumber(y)}`).join(' ');
}
