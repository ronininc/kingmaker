import type { ChildProcess } from 'node:child_process';

/** The caller must spawn a separate POSIX process group with detached:true.
 * Killing only the shell launcher can leave Blender holding stdout and the GPU. */
export function stopRenderProcess(child: ChildProcess): void {
  if (process.platform !== 'win32' && child.pid) {
    try { process.kill(-child.pid, 'SIGKILL'); return; } catch { /* Already exited, or fall back to direct child. */ }
  }
  child.kill('SIGKILL');
}
