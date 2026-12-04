#!/usr/bin/env node
// npm run kb:verify — read-only knowledge-base integrity scan (see desktop/kb-verify.mjs for the design).
//   npm run kb:verify -- [--index DIR] [--manifest FILE] [--fast] [--full-hash] [--json]
//   npm run kb:verify -- --capture-manifest OUT   (release machine: pin real checksums from a known-good index)
// Exit: CLEAN / UNKNOWN → 0, DIRTY → 2, error → 1.
import { cli } from '../desktop/kb-verify.mjs';

cli().then((code) => process.exit(code), (e) => { console.error(e?.stack ?? e); process.exit(1); });
