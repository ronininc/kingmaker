#!/usr/bin/env node
// scripts/measure-image-lane.mjs — measure ONE Z-Image drawing on this Mac with the Ollama models freed first.
// Run on the 16 GB Mac: node scripts/measure-image-lane.mjs [--out FILE] [--prompt "..."] [--host URL]
// The flow, the report fields and the pass rule are in lib/image-lane-measure.mjs; see docs/MAC-PROFILES.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { release as osRelease } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectMac } from '../lib/mac-profiles.mjs';
import { imageLaneSetup, makeImage } from '../lib/image-lane.mjs';
import { benchSlug, swapUsedMb } from '../lib/model-bench.mjs';
import { benchOutDir } from '../lib/bench-cli.mjs';
import { measureImageLane, DEFAULT_IMAGE_PROMPT } from '../lib/image-lane-measure.mjs';
import { resolvePaths } from '../lib/paths.mjs';

const USAGE = `usage: node scripts/measure-image-lane.mjs [--out FILE] [--prompt "words"] [--host http://127.0.0.1:11434]
  --out FILE    write the JSON report here (default: catalog/bench/image-lane-<chip>-<ram>gb.json, or Bench in Kingmaker's folder in the app)
  --prompt TEXT the words to draw (default: "${DEFAULT_IMAGE_PROMPT}")
  --host URL    Ollama's address (default: OLLAMA_HOST or http://127.0.0.1:11434)
  Run on macOS. It needs the image lane's files (sd-cli and the Z-Image weights) installed: see lib/image-lane.mjs.`;

export function parseArgs(argv = []) {
  const flag = (name, fallback = null) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
  return {
    help: argv.includes('--help') || argv.includes('-h'),
    prompt: flag('--prompt', DEFAULT_IMAGE_PROMPT),
    out: flag('--out'),
    host: (flag('--host') || process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, ''),
  };
}

function memLevel() { try { const n = Number(String(execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8' })).trim()); return Number.isFinite(n) && n > 0 ? n : null; } catch { return null; } }

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return 0; }
  const mac = detectMac();
  const out = args.out || join(benchOutDir(), `image-lane-${benchSlug(mac.brand, mac.ramGb)}.json`);
  const r = await measureImageLane({
    mac, setup: imageLaneSetup({ state: resolvePaths().state }), base: args.host, prompt: args.prompt, out,
    platform: process.platform, osRelease: osRelease(), memLevel, swapUsedMb, makeImage,
    writeReport: (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); },
    log: (line) => console.log(line),
  });
  if (r.message) console.error(`✗ ${r.message}`);
  return r.code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(`✗ ${e?.message ?? e}`); process.exitCode = 1; });
