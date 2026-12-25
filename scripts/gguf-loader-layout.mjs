#!/usr/bin/env node
// Give an older Qwen 3.5 GGUF the tensor layout today's loaders read (lib/gguf-loader-layout.mjs has the how and why).
//   node scripts/gguf-loader-layout.mjs <in.gguf> <out.gguf> [--by-head]
import { relayout } from '../lib/gguf-loader-layout.mjs';

const args = process.argv.slice(2), byHead = args.includes('--by-head'), [from, to] = args.filter((a) => !a.startsWith('--'));
if (!from || !to) { console.error('usage: node scripts/gguf-loader-layout.mjs <in.gguf> <out.gguf> [--by-head]'); process.exit(2); }
const r = relayout(from, to, { byHead });
if (!r.split) console.log('Nothing to split: this file already has the layout, or has no joined tensors. Nothing was written.');
else console.log(`${r.split} pairs split${r.turned ? `, the rows of ${r.turned} put in the loader's order` : ''}: ${r.tensors} tensors, ${r.size} bytes\nfile    ${r.sha256}\nweights ${r.weights}`);
