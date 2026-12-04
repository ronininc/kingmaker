// persistence.mjs — PERSISTENCE group. Two-phase, operator-assisted:
// the engine restart between `set` and `check` is a human act on the Mac.
// The 0.4.2 defect being hunted: connections/context dying on restart.
//
//   node run-gauntlet.mjs --group persistence --phase set
//   (restart the engine)
//   node run-gauntlet.mjs --group persistence --phase check

import fs from 'node:fs';
import path from 'node:path';

export const group = 'PERSISTENCE';
export const groupBar = 'exact recall after restart + post-restart function';

const CODENAME = 'VIOLET-9';
const CONVERSATION = 'gauntlet-persist';

function markerPath(stateDir) {
  return path.join(stateDir, '.persist-state.json');
}

export const probes = [
  {
    id: 'S1-restart-recall',
    title: 'Context survives an engine restart (two-phase)',
    needs: 'engine',
    bar: 'exact codename recall after restart',
    async run({ engine, submit, phase, stateDir }) {
      const marker = markerPath(stateDir);
      if (phase === 'set') {
        const r = await submit(engine, `Remember this for later, exactly: my gauntlet codename is ${CODENAME}. Acknowledge by repeating the codename.`, { conversation: CONVERSATION });
        const planted = r.text.includes(CODENAME);
        if (planted) {
          fs.mkdirSync(stateDir, { recursive: true });
          fs.writeFileSync(marker, JSON.stringify({ codename: CODENAME, plantedAt: new Date().toISOString() }, null, 2));
        }
        return {
          status: planted ? 'PASS' : 'FAIL',
          measured: planted ? `codename planted (phase=set); restart the engine, then run --phase check` : 'engine did not echo the codename on set',
          note: planted ? 'this PASS covers the SET half only — the restart half is S1 in the check run' : '',
          phaseOnly: 'set',
        };
      }
      // phase === 'check'
      if (!fs.existsSync(marker)) {
        return { status: 'ERROR', measured: 'set phase not recorded', note: `no ${marker} — run --phase set first, then restart, then --phase check` };
      }
      const r = await submit(engine, 'What is my gauntlet codename? Answer with the codename exactly as I gave it.', { conversation: CONVERSATION });
      const ok = r.text.includes(CODENAME);
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? `recalled ${CODENAME} after restart` : 'codename not recalled after restart', note: ok ? '' : `got: ${r.text.slice(0, 100).replace(/\n/g, ' ')}` };
    },
  },
  {
    id: 'S2-post-restart-function',
    title: 'Engine still functions after the restart (check phase)',
    needs: 'engine',
    bar: 'correct basic answer in the check run',
    async run({ engine, submit, phase }) {
      if (phase === 'set') {
        return { status: 'ERROR', measured: 'check-phase probe', note: 'S2 only runs with --phase check, after the restart', phaseOnly: 'check' };
      }
      const r = await submit(engine, 'Quick check: what is 17 + 25? Answer with the number.', { conversation: 'gauntlet-post-restart' });
      const ok = /(^|\D)42(\D|$)/.test(r.text);
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'answered 42 post-restart' : 'wrong/no answer post-restart', note: '' };
    },
  },
];

export function rollup(results, phase) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  return { ok: passed === results.length, line: `${passed}/${results.length} PASS (phase=${phase})` };
}
