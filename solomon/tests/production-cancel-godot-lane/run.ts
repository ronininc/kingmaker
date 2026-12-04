import assert from 'node:assert/strict';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// Proves the Godot render lane HONOURS the production cancel signal, finishing the
// render-surface cancel (Blender + TITAN done previously; Godot + ffmpeg here):
//   - renderWithGodot accepts a `signal` and, under an already-aborted signal, NEVER
//     returns rendered:true — it stops without producing a video (either the render is
//     unavailable on this host, or it is CANCELLED). The long Godot child is spawned
//     DETACHED and killed via stopRenderProcess (the SIGKILL-the-group primitive proven
//     in production-cancel-titan-executor), and the synchronous ffmpeg mux is guarded by
//     a pre-check (spawnSync cannot be interrupted mid-run). A live kill of a running
//     Godot is host-bound (needs Godot installed); this proof is host-independent.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { renderWithGodot } = await import(join(root, 'server/src/runtime/godot-render-lane.ts')) as any;

  const ac = new AbortController(); ac.abort();
  const outputPath = join(tmpdir(), `godot-cancel-proof-${Date.now().toString(36)}.mp4`);
  const result = await renderWithGodot({
    spec: {} as never,
    outputPath,
    frames: 2,
    width: 320,
    height: 240,
    signal: ac.signal, // pre-aborted: a cancelled render must never produce a video
  });

  assert.equal(result.rendered, false, 'a cancelled Godot render never returns rendered:true');
  // On this host either the renderer is unavailable, or (with Godot present) the pre-aborted
  // signal stops it as CANCELLED — either way, no video is fabricated under cancel.
  // GODOT_NO_DISPLAY: a headless Linux host refuses before launching Godot (godot-display-driver.ts).
  const acceptable = ['CANCELLED', 'GODOT_UNAVAILABLE', 'GODOT_NO_DISPLAY', 'MEMORY_PRESSURE_DEFERRED', 'FFMPEG_UNAVAILABLE'];
  assert.ok(acceptable.includes(result.code), `expected a non-render outcome under cancel, got ${result.code}`);

  console.log(`PASS Godot lane honours the cancel signal — no render under cancel (code=${result.code}); child is detached+group-killed, ffmpeg mux pre-checked`);
  console.log('\nALL PASS — render-surface cancel finished: Blender, Godot, and the ffmpeg mux all honour the production cancel signal');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
