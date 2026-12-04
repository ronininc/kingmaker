export interface ResourceWorkerFact {
  nodeId: string; state: string; lastSeenAt: string; attestedUntil: string;
}

/** Expiry affects eligibility only; observing never changes worker or job state. */
export function countFreshResources(workers: ResourceWorkerFact[], jobs: Array<{ nodeId: string; count: number }>,
  now: number, heartbeatTtlMs = 90_000) {
  const eligible = new Set<string>();
  let nextDeadline: number | null = null;
  for (const worker of workers) {
    const seen = Date.parse(worker.lastSeenAt);
    const expires = Math.min(seen + heartbeatTtlMs, Date.parse(worker.attestedUntil));
    if (!['ONLINE', 'BUSY'].includes(worker.state) || !Number.isFinite(expires) || seen > now || expires <= now) continue;
    eligible.add(worker.nodeId);
    nextDeadline = nextDeadline === null ? expires : Math.min(nextDeadline, expires);
  }
  return { activeWorkers: eligible.size,
    activeJobs: jobs.reduce((total, job) => total + (eligible.has(job.nodeId) && Number.isSafeInteger(job.count) && job.count > 0 ? job.count : 0), 0),
    nextDeadline };
}
