// The desktop can hear completed tasks even with no renderer. This uses the
// existing SSE transport, reconnecting only when its connection is lost.
import { subscribeControlEvents } from './shell-controls.mjs';

export function subscribeBackgroundTasks({ tenantId, onTask, ...transport } = {}) {
  let stopped = false;
  const stream = subscribeControlEvents({
    ...transport,
    onEvent: (event) => {
      if (stopped || event.data?.tenantId !== tenantId) return;
      const tasks = event.type === 'tasks.snapshot' ? event.data.tasks
        : event.type === 'task.changed' ? [event.data.task] : [];
      if (!Array.isArray(tasks) || tasks.some(task => task?.tenantId !== tenantId || typeof task.id !== 'string')) return;
      for (const task of tasks) {
        try { onTask?.(task); } catch { /* observation never breaks delivery */ }
      }
    },
  });
  return {
    status: stream.status,
    stop() { stopped = true; stream.stop(); },
  };
}
