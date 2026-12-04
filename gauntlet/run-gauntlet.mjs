#!/usr/bin/env node
// run-gauntlet.mjs — the Flagship Gauntlet runner. See GAUNTLET-SPEC.md.
//
//   node run-gauntlet.mjs [--group <name>] [--out <file>] [--list]
//                         [--phase set|check]
//
// Exit code 0 only when every probe PASSes. ENGINE-DOWN is a result,
// never a skip and never a pass.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectEngine, submit, submitStream } from './lib/engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TREE = { root: ROOT, mergedRoot: path.join(ROOT, 'work', 'merged-tree') };

const MODULES = [
  ['reasoning', 'probes/reasoning.mjs'],
  ['knowledge', 'probes/knowledge.mjs'],
  ['tools', 'probes/tools.mjs'],
  ['performance', 'probes/performance.mjs'],
  ['persistence', 'probes/persistence.mjs'],
  ['refusal', 'probes/refusal.mjs'],
  ['batteries', 'probes/batteries.mjs'],
];

function parseArgs(argv) {
  const args = { group: null, out: null, list: false, phase: 'check' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--group') args.group = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--phase') args.phase = argv[++i];
    else if (a === '--list') args.list = true;
    else if (a === '--help' || a === '-h') { console.log('usage: run-gauntlet.mjs [--group <name>] [--out <file>] [--list] [--phase set|check]'); process.exit(0); }
    else { console.error(`unknown arg: ${a}`); process.exit(2); }
  }
  return args;
}

function fmtLine(group, r) {
  const note = r.note ? ` — ${r.note}` : '';
  return `${group}/${r.id} ${r.status} measured=${JSON.stringify(r.measured)} bar=${JSON.stringify(r.bar)}${note}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mods = [];
  for (const [stem, rel] of MODULES) {
    const mod = await import(new URL(rel, import.meta.url).href);
    const probes = typeof mod.expand === 'function' ? mod.expand(TREE) : mod.probes;
    mods.push({ stem, group: mod.group, groupBar: mod.groupBar, probes, rollup: mod.rollup });
  }

  if (args.list) {
    for (const m of mods) {
      console.log(`\n${m.group} — bar: ${m.groupBar}`);
      for (const p of m.probes) console.log(`  ${p.id} [${p.needs}] ${p.title} — bar: ${p.bar}`);
    }
    return;
  }

  const selected = args.group
    ? mods.filter((m) => m.group.toLowerCase().includes(args.group.toLowerCase()) || m.stem === args.group.toLowerCase())
    : mods;
  if (selected.length === 0) { console.error(`no group matches --group ${args.group}`); process.exit(2); }

  const engine = await detectEngine();
  const runDate = new Date().toISOString().slice(0, 10);
  let commit = 'unknown';
  try { commit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a repo here */ }
  const frozen = process.env.GAUNTLET_FROZEN === '1';

  const ctx = {
    engine,
    submit,
    submitStream,
    tree: TREE,
    stateDir: HERE,
    phase: args.phase,
    runDate,
  };

  const header = [
    `# Flagship Gauntlet run — ${new Date().toISOString()}`,
    '',
    `- Host: ${os.hostname()} (${os.platform()} ${os.arch()})`,
    `- Tree: kingmaker-4.4 @ ${commit} (work/merged-tree)`,
    `- Engine: ${engine.up ? `UP — ${engine.detail}` : `DOWN — ${engine.detail}`}`,
    `- Phase: ${args.phase}`,
    frozen
      ? '- Run class: PROOF (frozen assembled tree, GAUNTLET_FROZEN=1)'
      : '- Run class: CALIBRATION (unfrozen tree and/or engine not the release unit — not a release proof)',
    '',
  ];

  const body = [];
  const totals = { PASS: 0, FAIL: 0, 'ENGINE-DOWN': 0, ERROR: 0 };
  let allOk = true;

  for (const m of selected) {
    body.push(`## ${m.group} — bar: ${m.groupBar}`, '');
    const results = [];
    for (const probe of m.probes) {
      if (probe.phaseOnly && probe.phaseOnly !== args.phase) continue;
      let result;
      if (probe.needs === 'engine' && !engine.up) {
        result = { id: probe.id, bar: probe.bar, status: 'ENGINE-DOWN', measured: 'engine unreachable', note: engine.detail };
      } else {
        try {
          const r = await probe.run(ctx);
          result = { id: probe.id, bar: probe.bar, ...r };
        } catch (e) {
          result = { id: probe.id, bar: probe.bar, status: 'ERROR', measured: 'probe threw', note: String(e.message || e).slice(0, 240) };
        }
      }
      results.push(result);
      totals[result.status] = (totals[result.status] || 0) + 1;
      const line = fmtLine(m.group, result);
      body.push(line);
      console.log(line);
    }
    if (typeof m.rollup === 'function' && results.length) {
      const roll = m.rollup(results, args.phase);
      if (!roll.ok) allOk = false;
      const line = `GROUP ${m.group}: ${roll.line} — ${roll.ok ? 'BAR MET' : 'BAR MISSED'}`;
      body.push('', line, '');
      console.log(line);
    }
    body.push('');
  }

  const green = allOk && totals.FAIL === 0 && totals.ERROR === 0 && totals['ENGINE-DOWN'] === 0 && totals.PASS > 0;
  const verdict = green
    ? 'VERDICT: GREEN — every probe passed its flagship bar.'
    : `VERDICT: NOT GREEN — ${totals.PASS} PASS, ${totals.FAIL} FAIL, ${totals['ENGINE-DOWN']} ENGINE-DOWN, ${totals.ERROR} ERROR. Failures are the deliverable; nothing above has been rounded up.`;
  body.push('---', verdict);
  console.log(verdict);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const outPath = args.out ? path.resolve(args.out) : path.join(HERE, `run-${stamp}.md`);
  fs.writeFileSync(outPath, [...header, ...body].join('\n') + '\n');
  console.log(`run file: ${outPath}`);
  process.exit(green ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(2); });
