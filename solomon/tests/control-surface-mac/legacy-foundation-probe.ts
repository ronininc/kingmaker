// Child-process probe for the LEGACY osascript lane (macos-control-foundation.ts). It pretends to be a
// darwin host BEFORE the foundation module is imported (the module captures the platform at load), so
// the real primitive code runs and spawns the real tool NAMES — which resolve, through PATH, to the
// fakes in ./fake-bin (the OS boundary). Run in its own process so the platform spoof and PATH never
// leak into the rest of the suite. Prints one `RESULT <json>` line.
Object.defineProperty(process, 'platform', { value: 'darwin' });

async function main(): Promise<void> {
  const op = process.argv[2];
  const mod = await import('../../server/src/runtime/native-control/macos-control-foundation.ts');
  let out: unknown;
  if (op === 'press') out = mod.pressAccessibilityElement({ label: process.argv[3] ?? '', role: process.argv[4] || undefined, confirmed: true });
  else if (op === 'focus') out = mod.focusAccessibilityElement({ label: process.argv[3] ?? '', role: process.argv[4] || undefined, confirmed: true });
  else if (op === 'type') out = mod.insertDictationText(process.argv[3] ?? '', true);
  else out = { ok: false, error: `unknown probe op ${op}` };
  console.log(`RESULT ${JSON.stringify(out)}`);
}
void main();
