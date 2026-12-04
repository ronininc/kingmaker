#!/usr/bin/env node
// cli.mjs — route one task from the command line.
//   node src/cli.mjs --task "…" [--artefact "…"] [--context "…"]
//                    [--availability config/kingmaker-availability.json]
//                    [--registry <path>] [--denylist config/denylist.json]
// Prints the full route record as JSON (the audit-ledger entry).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FallbackRouter, fileProvider, staticProvider } from './index.mjs';

const args = process.argv.slice(2);
function flag(name, fallback = null) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}
const task = flag('task');
if (!task) {
  console.error('usage: node src/cli.mjs --task "…" [--availability <file>] [--registry <path>]');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const registryPath = flag('registry', join(root, '..', '..', 'harvest-rajshalem5-2026-10-29', 'crm-wiring', 'agents256-registry.json'));
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const availabilityPath = flag('availability');
const availabilityProvider = availabilityPath ? fileProvider(availabilityPath) : staticProvider(null);
let denylist = [];
const denylistPath = flag('denylist');
if (denylistPath) denylist = JSON.parse(readFileSync(denylistPath, 'utf8')).denylist ?? [];

const router = new FallbackRouter({ registry, availabilityProvider, denylist });
const record = router.route({ task, artefact: flag('artefact'), context: flag('context') });
console.log(JSON.stringify(record, null, 2));
