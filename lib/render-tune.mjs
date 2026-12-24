// Turning the knobs. Between the coder's tries, the loop itself changes one number, colour or kind of shape of the script at a time, renders it small,
// and keeps what is nearer. A render takes a second or two, so this finds places, sizes, light and colours far faster than asking a model to guess them.
// The sorter (Open JEV) picks which line to turn first.
const COUNT = /(?:segments|ring_count|vertices|subdivisions|levels|render_levels|count|resolution\w*|samples|seed|frame\w*|octaves|detail|start|end|step)\s*=\s*$/i;
const near = (v) => Number(v.toPrecision(4)), FORMS = ['box', 'ball', 'cylinder', 'cone', 'capsule', 'egg', 'pyramid', 'ring', 'rock'];

/** Every number, #colour and kind of shape in the script that is worth turning, with its place in the text. */
export function knobs(code) {
  const out = []; let at = 0, row = 0;
  for (const line of code.split('\n')) {
    const here = at, no = row; at += line.length + 1; row += 1; if (/^\s*(#|import |from |def |for |while |if |elif |assert )/.test(line) || /range\(|keyframe|frame_set|\bmove\(/.test(line)) continue;
    // Quoted text and comments are blanked at the same length, so places still fit. Colours are read from the line itself.
    const bare = line.replace(/'[^'\n]*'|"[^"\n]*"/g, (s) => ' '.repeat(s.length)).replace(/#.*$/, (s) => ' '.repeat(s.length));
    for (const m of line.matchAll(/\bshape\(\s*(['"])(\w+)\1/g)) if (FORMS.includes(m[2]) && bare.length > m.index) out.push({ kind: 'form', at: here + m.index + m[0].length - 1 - m[2].length, was: m[2], line: no, text: line.trim() });
    for (const m of line.matchAll(/(['"])#([0-9a-f]{6})\1/gi)) if (bare.length > m.index) out.push({ kind: 'colour', at: here + m.index + 2, was: m[2], line: no, text: line.trim() });
    for (const m of bare.matchAll(/(?<![\w.\])])-?(?:\d+\.\d*|\.\d+|\d+)(?![\w.])/g)) {
      const before = bare.slice(0, m.index); if (COUNT.test(before) || /\[\s*$/.test(before) || /\*\*\s*$/.test(before)) continue;
      const sign = m[0].startsWith('-') && /[\w)\]]\s*$/.test(before) ? 1 : 0; // "a -1" is a minus, not a negative number
      const named = /(\w+)\s*=\s*(?:\([^()]*)?$/.exec(before)?.[1] ?? ''; out.push({ kind: 'number', at: here + m.index + sign, was: m[0].slice(sign), line: no, text: line.trim(), named });
    }
  }
  return out;
}

const mixed = (hex, f) => [0, 2, 4].map((i) => Math.max(0, Math.min(255, Math.round(f(parseInt(hex.slice(i, i + 2), 16), i / 2)))).toString(16).padStart(2, '0')).join('');
/** The values to try for a knob. `reach` shrinks from 1 as the easy gains run out. */
export function turns(k, reach = 1) {
  if (k.kind === 'form') return reach === 1 ? FORMS.filter((f) => f !== k.was) : [];
  if (k.kind === 'colour') { const s = 1 + 0.45 * reach, d = 40 * reach; return [mixed(k.was, (v) => v / s), mixed(k.was, (v) => v * s), ...[0, 1, 2].map((c) => mixed(k.was, (v, i) => (i === c ? v + d : v))), ...[0, 1, 2].map((c) => mixed(k.was, (v, i) => (i === c ? v - d : v)))].filter((x) => x !== k.was); }
  const v = Number(k.was), put = (x) => { const n = near(x); return Object.is(n, -0) ? '0' : String(n); };
  if (/^turn|^sun$|rotation/i.test(k.named)) { const s = (/^turn|^sun$/.test(k.named) ? 30 : 0.5) * reach; return [put(v + s), put(v - s)]; }
  if (/power|energy|strength|glow|size|radius\w*|depth|lens|scale/i.test(k.named) && v > 0 || Math.abs(v) >= 20) { const s = 1 + (/power|energy|strength/i.test(k.named) || Math.abs(v) >= 20 ? 0.7 : 0.3) * reach; return [put(v * s), put(v / s)]; }
  if (/roughness|metallic|glass|alpha|factor|amount|clouds|blur/i.test(k.named)) return [put(Math.min(1, v + 0.3 * reach)), put(Math.max(0, v - 0.3 * reach))].filter((x) => Number(x) !== v);
  const step = Math.max(0.25, Math.abs(v) * 0.25) * reach; return [put(v + step), put(v - step)];
}
export const turned = (code, k, value) => { const v = value.startsWith('-') && /[-+*/]\s*$/.test(code.slice(0, k.at)) ? `(${value})` : value; return code.slice(0, k.at) + v + code.slice(k.at + k.was.length); };

/**
 * Turns knobs until time runs out or nothing helps. `rate(code)` gives a score, or null when the script does not render.
 * `differences` (texts) and `choose` decide what is turned first, `only` which lines may change. Returns the nearest script found and how many renders it took.
 */
export async function tune({ code, rate, differences = [], choose = null, brief = '', until, now = Date.now, signal = null, least = 0.002, atOnce = 2, only = null }) {
  const first = await rate(code); let score = first, renders = 1; if (first === null) return { code, first, score, renders, kept: 0 }; let kept = 0;
  for (const reach of [1, 0.5, 0.25]) {
    let helped = true; while (helped && now() < until && !signal?.aborted) {
      helped = false; let left = [...new Set(knobs(code).filter((k) => !only || only.test(k.text)).map((k) => k.line))];
      while (left.length && now() < until && !signal?.aborted) {
        // One line at a time. The sorter reads the next few and says which one to turn.
        const all = knobs(code), few = left.slice(0, 6), texts = few.map((l) => all.find((k) => k.line === l)?.text.slice(0, 140) ?? '');
        const i = choose && few.length > 1 && differences.length && reach === 1 ? await choose({ question: 'Which line of the script should be changed to fix this difference?', context: `${brief}\n${differences.slice(0, 3).join('\n')}`.slice(0, 900), options: texts, signal }).catch(() => null) : 0, row = few[i] ?? few[0]; left = left.filter((l) => l !== row);
        const count = all.filter((k) => k.line === row).length;
        for (let n = 0; n < count && now() < until && !signal?.aborted; n += 1) {
          let k = knobs(code).filter((x) => x.line === row)[n]; if (!k) break; const values = turns(k, reach); let best = null;
          for (let v = 0; v < values.length && !signal?.aborted; v += atOnce) { const some = values.slice(v, v + atOnce), got = await Promise.all(some.map((x) => rate(turned(code, k, x)))); renders += some.length; got.forEach((s, j) => { if (s !== null && s > score + least && s > (best?.s ?? -1)) best = { s, x: some[j] }; }); }
          // A turn that helps is taken again the same way, while it goes on helping.
          while (best && !signal?.aborted) { const next = turned(code, k, best.x), from = k.was; code = next; score = best.s; kept += 1; helped = true; best = null; if (k.kind !== 'number' || now() >= until) break; k = knobs(code).filter((x) => x.line === row)[n]; if (!k) break; const step = Number(k.was) - Number(from), x = String(near(Number(k.was) + step)); if (x === k.was || !Number.isFinite(step)) break; const s = await rate(turned(code, k, x)); renders += 1; if (s !== null && s > score + least) best = { s, x }; }
        }
      }
    }
  }
  return { code, first, score, renders, kept };
}
