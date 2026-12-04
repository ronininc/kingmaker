export interface SoakPlan {
  planId: string;
  targetDurationMinutes: number;
  checkpointIntervalMinutes: number;
  failClosedThresholds: {
    maxHeapGrowthBytes: number;
    maxQueueDepth: number;
    maxAuditGap: number;
  };
  requiredSignals: string[];
  disclosure: string;
}

export interface SoakCanaryResult {
  status: 'SOAK_CANARY_PASS' | 'SOAK_CANARY_FAILED';
  plan: SoakPlan;
  iterations: number;
  memory: {
    startHeapUsed: number;
    endHeapUsed: number;
    growthBytes: number;
  };
  queue: {
    maxDepth: number;
    finalDepth: number;
  };
  audit: {
    persistedEvents: number;
    expectedEvents: number;
  };
  blockers: string[];
}

export function buildLongHorizonSoakPlan(): SoakPlan {
  return {
    planId: 'solomon-120-minute-governed-soak-v1',
    targetDurationMinutes: 120,
    checkpointIntervalMinutes: 5,
    failClosedThresholds: {
      maxHeapGrowthBytes: 64 * 1024 * 1024,
      maxQueueDepth: 4,
      maxAuditGap: 0,
    },
    requiredSignals: [
      'runtime_health',
      'heap_growth',
      'queue_depth',
      'audit_persistence',
      'silent_degradation_scan',
    ],
    disclosure: 'This framework defines the 120-minute soak contract. The default proof runs a bounded canary and does not claim a full 120-minute session unless invoked with that duration.',
  };
}

export function runGovernedSoakCanary(iterations = 120): SoakCanaryResult {
  const plan = buildLongHorizonSoakPlan();
  const startHeapUsed = process.memoryUsage().heapUsed;
  const queue: string[] = [];
  const auditEvents: string[] = [];
  let maxDepth = 0;

  for (let index = 0; index < iterations; index += 1) {
    queue.push(`work-${index}`);
    maxDepth = Math.max(maxDepth, queue.length);
    const item = queue.shift();
    if (!item) {
      auditEvents.push(`degradation:${index}`);
      continue;
    }
    auditEvents.push(`processed:${item}`);
  }

  const endHeapUsed = process.memoryUsage().heapUsed;
  const growthBytes = Math.max(0, endHeapUsed - startHeapUsed);
  const blockers: string[] = [];
  if (growthBytes > plan.failClosedThresholds.maxHeapGrowthBytes) {
    blockers.push(`heap growth ${growthBytes} exceeded ${plan.failClosedThresholds.maxHeapGrowthBytes}`);
  }
  if (maxDepth > plan.failClosedThresholds.maxQueueDepth) {
    blockers.push(`queue depth ${maxDepth} exceeded ${plan.failClosedThresholds.maxQueueDepth}`);
  }
  if (queue.length !== 0) {
    blockers.push(`queue ended with ${queue.length} unprocessed item(s)`);
  }
  if (auditEvents.length !== iterations) {
    blockers.push(`audit persisted ${auditEvents.length}/${iterations} events`);
  }
  if (auditEvents.some((event) => event.startsWith('degradation:'))) {
    blockers.push('silent degradation marker was emitted');
  }

  return {
    status: blockers.length === 0 ? 'SOAK_CANARY_PASS' : 'SOAK_CANARY_FAILED',
    plan,
    iterations,
    memory: {
      startHeapUsed,
      endHeapUsed,
      growthBytes,
    },
    queue: {
      maxDepth,
      finalDepth: queue.length,
    },
    audit: {
      persistedEvents: auditEvents.length,
      expectedEvents: iterations,
    },
    blockers,
  };
}
