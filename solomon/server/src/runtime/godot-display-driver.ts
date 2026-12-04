// Which Godot window + rendering driver a Movie Maker capture uses on this OS.
//
// The render lanes need a REAL window: --headless uses the "dummy" display driver, frame_post_draw never
// fires, and nothing is captured. macOS gets its native window + Metal (the proven daily-driver path).
// Linux and Windows get their native window + Vulkan. A Linux host with no display server (a headless home
// base) cannot open that window at all, so the lane refuses with the reason instead of crashing Godot.

export type GodotWindowDriver =
  | { ok: true; args: string[] }
  | { ok: false; code: 'GODOT_NO_DISPLAY' | 'GODOT_UNSUPPORTED_PLATFORM'; reason: string };

export function godotWindowDriver(platform: NodeJS.Platform | string = process.platform, env: NodeJS.ProcessEnv = process.env): GodotWindowDriver {
  if (platform === 'darwin') return { ok: true, args: ['--display-driver', 'macos', '--rendering-driver', 'metal'] };
  if (platform === 'win32') return { ok: true, args: ['--display-driver', 'windows', '--rendering-driver', 'vulkan'] };
  if (platform === 'linux') {
    if (String(env.WAYLAND_DISPLAY ?? '').trim()) return { ok: true, args: ['--display-driver', 'wayland', '--rendering-driver', 'vulkan'] };
    if (String(env.DISPLAY ?? '').trim()) return { ok: true, args: ['--display-driver', 'x11', '--rendering-driver', 'vulkan'] };
    return {
      ok: false,
      code: 'GODOT_NO_DISPLAY',
      reason: 'Godot captures through a real window, and this Linux host has no display server (DISPLAY and WAYLAND_DISPLAY are unset). Run Solomon in a desktop session on this machine, or set DISPLAY to one, to render on this lane.',
    };
  }
  return { ok: false, code: 'GODOT_UNSUPPORTED_PLATFORM', reason: `Godot window capture is not wired for ${platform}.` };
}
