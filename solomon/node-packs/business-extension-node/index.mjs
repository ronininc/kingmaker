// Business extension node — capability "business-extension-summary".
//
// Turns a business goal into a quantified gap analysis and a prioritized initiative plan. Pure, deterministic
// computation — no imports, no I/O, no network, no dynamic code. It reads only what the caller supplies (the
// manifest's crm_readonly permission is satisfied by the CALLER passing CRM figures in; the pack itself has
// no data access).
//
// Input (all optional; nothing is invented):
//   goal: string
//   current: number, target: number, unit?: string, periods?: integer (e.g. weeks/months left), periodLabel?: string
//   initiatives: [{ name, impact: 1..10, confidence: 1..10, ease: 1..10 }]
//
// Method: gap = target - current; required LINEAR change per period and required COMPOUND rate per period;
// initiatives ranked by ICE (impact × confidence × ease, 1..1000). Missing figures are reported as missing.
function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function num(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function round(value, places = 2) {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function score10(value) {
  const n = num(value);
  return n !== null && n >= 1 && n <= 10 ? n : null;
}

export async function execute({ capability, input }) {
  const data = input && typeof input === 'object' ? input : {};
  const goal = text(data.goal) || 'the current business goal';
  const unit = text(data.unit, 24);
  const periodLabel = text(data.periodLabel, 24) || 'period';
  const current = num(data.current);
  const target = num(data.target);
  const periodsRaw = num(data.periods);
  const periods = periodsRaw !== null && Number.isInteger(periodsRaw) && periodsRaw > 0 ? periodsRaw : null;
  const fmt = (n) => `${round(n)}${unit ? ` ${unit}` : ''}`;

  const missing = [];
  if (current === null) missing.push('current');
  if (target === null) missing.push('target');
  if (periods === null) missing.push('periods');

  let gapLine = '';
  const gap = {};
  if (current !== null && target !== null) {
    gap.absolute = round(target - current, 4);
    gap.relative = current !== 0 ? round((target - current) / Math.abs(current), 4) : null;
    gapLine = target === current
      ? ` Already at target (${fmt(current)}).`
      : ` Gap: ${fmt(current)} → ${fmt(target)} = ${target > current ? '+' : ''}${fmt(target - current)}${gap.relative !== null ? ` (${round(gap.relative * 100, 1)}%)` : ''}.`;
    if (periods !== null && target !== current) {
      gap.linearPerPeriod = round((target - current) / periods, 4);
      gapLine += ` Requires ${target > current ? '+' : ''}${fmt((target - current) / periods)} per ${periodLabel} over ${periods} ${periodLabel}(s)`;
      if (current > 0 && target > 0) {
        gap.compoundRatePerPeriod = round((target / current) ** (1 / periods) - 1, 6);
        gapLine += `, or ${round(gap.compoundRatePerPeriod * 100, 2)}% compounding per ${periodLabel}`;
      }
      gapLine += '.';
    }
  }

  const ignored = [];
  const initiatives = [];
  if (Array.isArray(data.initiatives)) {
    for (const raw of data.initiatives.slice(0, 50)) {
      const name = text(raw && raw.name, 120);
      if (!name) continue;
      const impact = score10(raw.impact);
      const confidence = score10(raw.confidence);
      const ease = score10(raw.ease);
      if (impact === null || confidence === null || ease === null) { ignored.push(`${name} (impact/confidence/ease must each be 1..10)`); continue; }
      initiatives.push({ name, impact, confidence, ease, ice: impact * confidence * ease });
    }
  }
  initiatives.sort((a, b) => b.ice - a.ice || a.name.localeCompare(b.name));

  const plan = initiatives.length
    ? ` Priority (ICE = impact×confidence×ease): ${initiatives.map((i, idx) => `${idx + 1}. ${i.name} ${i.ice}`).join('; ')}.`
    : ' No scored initiatives were supplied, so none were prioritized.';

  const quantified = current !== null && target !== null;
  return {
    summary: quantified
      ? `Business extension analysis for ${goal}:${gapLine}${initiatives.length ? ` Lead initiative: ${initiatives[0].name} (ICE ${initiatives[0].ice}).` : ''}`
      : `Business extension analysis for ${goal}: not quantified — ${missing.filter((m) => m !== 'periods').join(' and ')} not supplied, so no gap was computed.${initiatives.length ? ` Lead initiative: ${initiatives[0].name} (ICE ${initiatives[0].ice}).` : ''}`,
    detail: `Capability ${capability} computed from caller-supplied figures only.${gapLine}${plan}`
      + (missing.length ? ` Missing inputs (not assumed): ${missing.join(', ')}.` : '')
      + (ignored.length ? ` Ignored initiatives: ${ignored.join('; ')}.` : ''),
    dataSources: ['local_runtime'],
    analysis: { goal, unit, current, target, periods, gap, initiatives, missing, ignored },
  };
}
