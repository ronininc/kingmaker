// THE ONE SPOKEN STARTUP STATUS (pure, no Electron) — what it says, and when it may say it.
// Called by main's finalizeVoiceArm once speech is warm; unit-tested in tests/startup-health-narration-ack.
//
// Live 2026-10-05 (21:27:43Z, 8 GB cold start, 10 GB swap): "Condition yellow. A few systems are still
// warming up — you can start; check the dashboard." landed in the middle of the operator's command, and
// told them nothing they could act on by ear. Two rules now:
//   WHEN — never while the operator is talking or a turn is live: wait (bounded) for a quiet, idle
//          moment, and drop the line rather than talk over them. It is advisory; the dashboard keeps it.
//   WHAT — say WHAT is still warming and that commands already work. No "check the dashboard".

/** Soft boot-briefing warnings (server/src/runtime/boot-briefing.ts) → what is still coming up, by ear. */
const WARMING_NAMES = [
  [/local ai is unavailable/i, 'the local AI model'],
  [/internet is not validated/i, 'online research'],
];

/**
 * @param {{ healthKnown: boolean, hard?: string[], soft?: string[] }} input
 * @returns {{ condition: 'GREEN'|'YELLOW'|'RED', line: string, warming: string[] }}
 */
export function composeStartupHealthLine({ healthKnown, hard = [], soft = [] } = {}) {
  const broken = healthKnown && hard.length > 0;
  // CONDITION COLOR CODE — GREEN = all systems go; RED = a genuine hard failure needs attention;
  // YELLOW = warming or status not yet known (usable, advisory).
  const condition = !healthKnown ? 'YELLOW' : broken ? 'RED' : soft.length > 0 ? 'YELLOW' : 'GREEN';
  const warming = [];
  for (const warning of soft) {
    for (const [pattern, name] of WARMING_NAMES) if (pattern.test(String(warning)) && !warming.includes(name)) warming.push(name);
  }
  let line;
  if (condition === 'GREEN') line = 'Condition green. All systems go.';
  else if (condition === 'RED') line = 'Condition red. Some systems need attention — check the dashboard.';
  else if (!healthKnown) line = 'Condition yellow. Voice is ready and you can give commands now. System status is still loading.';
  else if (warming.length) line = `Condition yellow. You can give commands now. Still warming up: ${joinSpoken(warming)}.`;
  else line = 'Condition yellow. You can give commands now.';
  return { condition, line, warming };
}

function joinSpoken(items) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Resolve true once the voice loop has been idle (isBusy() false) for `quietMs` straight, or false
 * when that never happens within `maxWaitMs`. The caller drops an unprompted line on false.
 * @param {{ isBusy: () => boolean, now?: () => number, sleep?: (ms:number) => Promise<void>, maxWaitMs?: number, quietMs?: number, pollMs?: number }} deps
 */
export async function waitForVoiceIdle({ isBusy, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = 20000, quietMs = 1500, pollMs = 250 } = {}) {
  const started = now();
  let quietSince = null;
  for (;;) {
    let busy = true;
    try { busy = isBusy() === true; } catch { busy = true; }
    const t = now();
    if (busy) quietSince = null;
    else if (quietSince === null) quietSince = t;
    if (quietSince !== null && t - quietSince >= quietMs) return true;
    if (t - started >= maxWaitMs) return false;
    await sleep(pollMs);
  }
}
