// HEADLESS CHROME GPU — one decision, stated once.
//
// Both capture lanes (Titan scene rasterisation and evidence screenshots) passed
// --disable-gpu. That flag is inherited folklore from the OLD headless mode,
// where the GPU path was genuinely unstable. Under --headless=new on Apple
// silicon it is not stability insurance, it is an amputation.
//
// ── MEASURED ON THIS MACHINE, NOT ASSUMED ────────────────────────────────────
//
//   without --disable-gpu : ANGLE (Apple, ANGLE Metal Renderer: Apple M3)
//   with    --disable-gpu : NO_WEBGL2_CONTEXT
//   with    --disable-gpu --use-gl=swiftshader : NO_WEBGL2_CONTEXT
//
// The flag does not select a slow software renderer. It removes WebGL2
// ENTIRELY — getContext('webgl2') returns null. Even asking explicitly for
// SwiftShader does not bring it back.
//
// ── WHAT THIS DOES AND DOES NOT FIX ──────────────────────────────────────────
//
// Honestly: it fixes nothing that is currently broken. composeSceneDocument
// emits pure CSS — a gradient and some text — which rasterises fine without a
// GPU. Nothing renders blank today.
//
// What it does is UNBLOCK. A scene document that uses WebGL, three.js, WebGPU or
// a 3D canvas would today produce a blank frame with no error, because a null
// context throws inside page script and the screenshot still succeeds. That is
// the worst failure shape this runtime has: a confident, empty artifact. The
// route from "a text card with a gradient" to something worth showing a customer
// runs through that context, so the flag has to go before the work starts rather
// than after someone spends a day debugging a blank PNG.
//
// ── THE COST, STATED ─────────────────────────────────────────────────────────
//
// Enabling the GPU starts a Chrome GPU process, which costs memory on a machine
// that does not have much. These processes are short-lived — one render, then
// exit — so the cost is transient rather than resident. SOLOMON_DISABLE_GPU=1
// restores the old behaviour for anyone who needs it, and the reason is logged
// rather than silent.

export interface GpuDecision {
  /** Flags to add to the Chrome argv. */
  flags: string[];
  /** TRUE when the GPU is available to page content. */
  gpuEnabled: boolean;
  reason: string;
}

/**
 * Decide the GPU flags for a headless capture. Defaults to ENABLED because the
 * measured alternative is not "slower", it is "no WebGL at all".
 */
export function headlessGpuFlags(env: NodeJS.ProcessEnv = process.env): GpuDecision {
  const disabled = String(env.SOLOMON_DISABLE_GPU ?? '').trim() === '1';
  if (disabled) {
    return {
      flags: ['--disable-gpu'],
      gpuEnabled: false,
      reason: 'SOLOMON_DISABLE_GPU=1 is set, so the GPU is off. WebGL2 will be unavailable to page content and any 3D scene will rasterise blank.',
    };
  }
  return {
    flags: [],
    gpuEnabled: true,
    reason: 'GPU left enabled so page content can obtain a WebGL2 context. Set SOLOMON_DISABLE_GPU=1 to force the old software path.',
  };
}
