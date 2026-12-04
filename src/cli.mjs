#!/usr/bin/env node
// cli.mjs — W2 safe-box tool surface. Each subcommand is one manifest tool
// (see tools-manifest.json). Usage:
//   node src/cli.mjs --root <data-dir> submit_md <file.md>
//   node src/cli.mjs --root <data-dir> inspect <intake_id>
//   node src/cli.mjs --root <data-dir> inspect_report <intake_id>
//   node src/cli.mjs --root <data-dir> admit <intake_id>
//   node src/cli.mjs --root <data-dir> library_list
// Output: one JSON object on stdout. Exit 0 on a completed operation
// (a refuse verdict is a completed operation), 2 on usage/IO errors.
import path from 'node:path';
import { SafeBox } from './safebox.mjs';

const args = process.argv.slice(2);
const rIdx = args.indexOf('--root');
const root = rIdx >= 0 ? args[rIdx + 1] : path.resolve(process.cwd(), 'data');
const rest = args.filter((_, i) => i !== rIdx && i !== rIdx + 1);
const [cmd, arg] = rest;
const box = new SafeBox(root);
try {
  let out;
  if (cmd === 'submit_md') out = box.submitMd(arg);
  else if (cmd === 'inspect') out = box.inspect(arg);
  else if (cmd === 'inspect_report') out = box.inspectReport(arg);
  else if (cmd === 'admit') out = box.admit(arg);
  else if (cmd === 'library_list') out = box.libraryList();
  else { console.error('usage: cli.mjs --root <dir> submit_md|inspect|inspect_report|admit|library_list [arg]'); process.exit(2); }
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error(JSON.stringify({ error: e.message }));
  process.exit(2);
}
