// SOLOMON — CLEAR POLLUTED macOS TCC ENTRIES (no Apple Developer account needed).
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
// Every past Solomon install that was ad-hoc signed (`codesign --sign -`) got a
// DIFFERENT code identity, so macOS TCC (the privacy permission store) recorded a
// SEPARATE, orphaned Microphone/Camera/Full-Disk-Access entry for each one. Those
// stale entries pollute Privacy & Security and can wedge the grant: macOS keys a
// permission to the app's designated requirement, and with a dozen dead
// requirements on file a fresh grant may not "take". The operator saw exactly this
// — "I can't add Solomon to my permission set."
//
// The fix is two steps, both free (no $99 Apple Developer account):
//   1. Give the app a STABLE identity so a grant PERSISTS — already done by
//      scripts/solomon-mac-selfsigned-identity.mjs ("Solomon Local").
//   2. RESET the polluted TCC entries for the bundle id so the next launch prompts
//      cleanly and the grant sticks — THIS script.
//
// `tccutil reset <service> <bundle-id>` clears one app's grant for one service. It
// is SAFE and REVERSIBLE: it only makes macOS ask again the next time the app needs
// that permission. It is per-user and needs no sudo for the user's own TCC store.
//
// ── SAFETY ───────────────────────────────────────────────────────────────────
// DRY-RUN BY DEFAULT: prints the exact commands and changes NOTHING. Pass --apply to
// actually reset. Darwin-only: on any other host it prints DEFERRED-TO-MAC and exits 0
// (it authors the on-Mac flow, never fakes it). Scoped to the Solomon bundle id ONLY —
// it never touches another app's permissions and never resets a whole service globally.

import { spawnSync } from 'node:child_process';

const BUNDLE_ID = process.env.SOLOMON_BUNDLE_ID?.trim() || 'com.ronin.solomon';
// The fabrication edition ships under its own id; reset both so neither is left polluted.
const BUNDLE_IDS = [BUNDLE_ID, `${BUNDLE_ID}.fabrication`];
// The TCC services Solomon uses. SystemPolicyAllFiles is Full Disk Access (the iMessage lane).
const SERVICES = [
  { tcc: 'Microphone', why: 'wake word, voice commands, spoken interaction' },
  { tcc: 'Camera', why: 'opt-in visual addressing / target gestures' },
  { tcc: 'SystemPolicyAllFiles', why: 'Full Disk Access — reading ~/Library/Messages/chat.db for the iMessage lane' },
  { tcc: 'AppleEvents', why: 'Automation — osascript / System Events control of other apps (governed Mac control, Messages ack release)' },
  { tcc: 'Accessibility', why: 'Accessibility — reading and pressing on-screen controls for governed Mac control (osascript AX lane, ghost-os)' },
  { tcc: 'ScreenCapture', why: 'Screen Recording — evidence screenshots shown before you confirm a Mac action' },
  { tcc: 'ListenEvent', why: 'input monitoring (only if a global hotkey is used)' },
];

// --services-json: print the TCC services this script resets and exit (any host; used by
// tests/mac-packaging-declarations). Changes nothing.
if (process.argv.includes('--services-json')) {
  console.log(JSON.stringify(SERVICES.map((s) => s.tcc)));
  process.exit(0);
}

const apply = process.argv.includes('--apply');

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

if (process.platform !== 'darwin') {
  console.log('DEFERRED-TO-MAC: TCC/tccutil exist only on macOS. This script authors the on-Mac reset flow; run it on the operator’s Mac.');
  process.exit(0);
}

console.log(`Solomon TCC reset — bundle ids: ${BUNDLE_IDS.join(', ')}`);
console.log(apply
  ? 'APPLY mode: resetting the polluted entries now (macOS will re-prompt on next launch).\n'
  : 'DRY-RUN (default): showing what would run. Re-run with --apply to actually reset.\n');

let applied = 0;
let skipped = 0;
for (const { tcc, why } of SERVICES) {
  for (const id of BUNDLE_IDS) {
    const label = `tccutil reset ${tcc} ${id}`;
    if (!apply) {
      console.log(`  would run: ${label}   (${why})`);
      skipped += 1;
      continue;
    }
    const r = run('tccutil', ['reset', tcc, id]);
    // tccutil returns non-zero when there was nothing to reset for that id — that is fine (already clean).
    const ok = r.code === 0;
    console.log(`  ${ok ? 'reset ' : 'clean '} ${label}${r.out ? `  — ${r.out}` : ''}`);
    applied += 1;
  }
}

console.log('');
if (apply) {
  console.log(`Done — ${applied} reset call(s) issued. NEXT:`);
  console.log('  1. Rebuild/sign with the stable identity:  SOLOMON_SIGNING_IDENTITY="Solomon Local" npm run package:mac');
  console.log('  2. Launch Solomon and GRANT Microphone (and Full Disk Access for iMessage) when macOS asks — it will now stick.');
  console.log('  3. In System Settings → Privacy & Security, delete any leftover duplicate "Solomon" rows by hand if present.');
} else {
  console.log('Nothing changed. Re-run with --apply to reset, then rebuild with the stable identity and grant once.');
}
process.exit(0);
