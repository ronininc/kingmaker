import { spawn } from 'node:child_process';

// Kernel waits, not an interval that samples process.kill(pid, 0). This helper
// observes one existing process; it never starts, signals or reparents that process.
const SCRIPT = String.raw`
import os, sys, select, errno
pid = int(sys.argv[1])
try:
    if hasattr(select, 'kqueue'):
        q = select.kqueue()
        q.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
            flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT, fflags=select.KQ_NOTE_EXIT),
            select.kevent(0, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD)], 0, 0)
        print('watching', flush=True)
        for event in q.control(None, 2, None):
            if event.filter == select.KQ_FILTER_PROC:
                print('exited', flush=True)
    elif hasattr(os, 'pidfd_open'):
        fd = os.pidfd_open(pid)
        print('watching', flush=True)
        ready, _, _ = select.select([fd, 0], [], [])
        if fd in ready: print('exited', flush=True)
        os.close(fd)
    else:
        print('unavailable', flush=True)
except OSError as error:
    print('exited' if error.errno == errno.ESRCH else 'unavailable', flush=True)
except Exception:
    print('unavailable', flush=True)
`;

/** Closing kills only our short helper, never the observed listener. */
export function watchProcessExit(pid: number, report: (state: 'watching' | 'exited' | 'unavailable') => void) {
  const helper = spawn(process.env.SOLOMON_STATUS_PYTHON || 'python3', ['-I', '-c', SCRIPT, String(pid)],
    { shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  let closed = false, terminal = false, pending = '';
  const finish = (state: 'exited' | 'unavailable') => {
    if (closed || terminal) return;
    terminal = true;
    clearTimeout(deadline);
    report(state);
  };
  // Bounded registration only; a successfully attached kernel wait has no timer.
  const deadline = setTimeout(() => { finish('unavailable'); helper.kill('SIGTERM'); }, 4_000);
  deadline.unref();
  helper.stdout.on('data', (chunk: Buffer) => {
    if (closed || terminal) return;
    pending += chunk.toString('utf8');
    if (pending.length > 128) { finish('unavailable'); helper.kill('SIGTERM'); return; }
    let end: number;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end); pending = pending.slice(end + 1);
      if (line === 'watching') { clearTimeout(deadline); report('watching'); }
      else if (line === 'exited' || line === 'unavailable') finish(line);
      else { finish('unavailable'); helper.kill('SIGTERM'); }
    }
  });
  helper.once('error', () => finish('unavailable'));
  helper.stdin.on('error', () => { /* closing a finished observer pipe is harmless */ });
  helper.stdout.on('error', () => finish('unavailable'));
  helper.once('exit', () => finish('unavailable'));
  return () => {
    if (closed) return;
    closed = true; clearTimeout(deadline); helper.stdin.end(); helper.kill('SIGTERM');
  };
}
