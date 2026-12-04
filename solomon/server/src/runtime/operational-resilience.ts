import { performance } from 'node:perf_hooks';

export interface BoundedLoadOperation {
  operationId: string;
  tenantId: string;
  expectFailure?: boolean;
  expectedFailureCode?: string;
}

export interface BoundedLoadOperationResult {
  operationId: string;
  tenantId: string;
  auditId: string;
}

export interface AuthoritativeReceiptVerification {
  verified: boolean;
  receiptId: string;
  tenantId: string;
  operationId: string;
  authority: string;
  detail: string;
}

export interface BoundedLoadExecutor {
  (operation: BoundedLoadOperation, signal: AbortSignal): Promise<BoundedLoadOperationResult>;
}

export interface BoundedLoadRecoveryProbe {
  (signal: AbortSignal): Promise<BoundedLoadOperationResult>;
}

export interface AuthoritativeResultReceiptVerifier {
  (
    operation: BoundedLoadOperation,
    result: BoundedLoadOperationResult,
    signal: AbortSignal,
  ): Promise<AuthoritativeReceiptVerification>;
}

export interface AuthoritativeRecoveryReceiptVerifier {
  (result: BoundedLoadOperationResult, signal: AbortSignal): Promise<AuthoritativeReceiptVerification>;
}

export interface OperationalResilienceReport {
  status: 'BOUNDED_CANARY_PROVEN' | 'BOUNDED_CANARY_BLOCKED';
  measuredAt: string;
  metrics: {
    scheduled: number;
    completed: number;
    executorFulfilled: number;
    expectedFailures: number;
    observedExactExpectedFailures: number;
    unexpectedExecutorFailures: number;
    unexpectedExecutorSuccesses: number;
    executorTimeouts: number;
    receiptVerificationTimeouts: number;
    configuredConcurrency: number;
    peakConcurrency: number;
    elapsedMs: number;
    completedOperationsPerSecond: number;
    executorLatencyMs: {
      p50: number;
      p95: number;
      p99: number;
      max: number;
    };
  };
  returnedFieldConsistency: {
    tenantEchoMismatches: number;
    operationIdEchoMismatches: number;
    missingReturnedReceiptIds: number;
    duplicateReturnedReceiptIds: number;
    disclosure: string;
  };
  authoritativeReceiptVerification: {
    expectedSuccessfulOperationReceipts: number;
    verifiedSuccessfulOperationReceipts: number;
    failedSuccessfulOperationReceipts: number;
    authorities: string[];
    disclosure: string;
  };
  recovery: {
    attempted: true;
    executorFulfilled: boolean;
    authoritativeReceiptVerified: boolean;
    succeeded: boolean;
    detail: string;
  };
  timeoutSafety: {
    timeoutCount: number;
    abortSignalsDelivered: number;
    executorOrVerifierSettledWithinGrace: number;
    unsettledAfterAbortGrace: number;
    abortSettlementGraceMs: number;
    lateSideEffectsExcluded: boolean;
    timeoutContainmentClaimed: false;
    disclosure: string;
  };
  readiness: {
    boundedConcurrentLoadProven: boolean;
    settledInjectedFailureRecoveryProven: boolean;
    returnedFieldConsistencyProven: boolean;
    authoritativeTenantReceiptIsolationProven: boolean;
    authoritativeReceiptPersistenceProven: boolean;
    timeoutFreeExecutionProven: boolean;
    financialProductionLoadReady: false;
    disclosure: string;
  };
  blockers: string[];
}

export interface RunBoundedOperationalLoadInput {
  operations: BoundedLoadOperation[];
  concurrency: number;
  operationTimeoutMs: number;
  execute: BoundedLoadExecutor;
  verifyResultReceipt: AuthoritativeResultReceiptVerifier;
  recoveryProbe: BoundedLoadRecoveryProbe;
  verifyRecoveryReceipt: AuthoritativeRecoveryReceiptVerifier;
}

const MAX_CANARY_OPERATIONS = 10_000;
const MAX_CANARY_CONCURRENCY = 64;
const MAX_OPERATION_TIMEOUT_MS = 60_000;
const ABORT_SETTLEMENT_GRACE_MS = 25;

interface TimeoutObservation {
  label: string;
  settled: boolean;
  settledPromise: Promise<void>;
}

class ObservedOperationTimeout extends Error {
  constructor(readonly observation: TimeoutObservation, timeoutMs: number) {
    super(`OPERATION_TIMEOUT:${timeoutMs}:${observation.label}`);
  }
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil(sorted.length * fraction) - 1);
  return Number(sorted[index].toFixed(3));
}

async function executeWithTimeout<T>(
  label: string,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutObservations: TimeoutObservation[],
): Promise<T> {
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  const rawExecution = Promise.resolve().then(() => operation(controller.signal));
  const observation: TimeoutObservation = {
    label,
    settled: false,
    settledPromise: Promise.resolve(),
  };
  observation.settledPromise = rawExecution.then(
    () => { observation.settled = true; },
    () => { observation.settled = true; },
  );
  try {
    return await Promise.race([
      rawExecution,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          timeoutObservations.push(observation);
          reject(new ObservedOperationTimeout(observation, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function validVerification(
  verification: AuthoritativeReceiptVerification,
  expectedReceiptId: string,
  expectedTenantId: string,
  expectedOperationId: string,
): boolean {
  return verification?.verified === true
    && verification.receiptId === expectedReceiptId
    && verification.tenantId === expectedTenantId
    && verification.operationId === expectedOperationId
    && Boolean(verification.authority?.trim())
    && Boolean(verification.detail?.trim());
}

function validateInput(input: RunBoundedOperationalLoadInput): void {
  if (!Number.isInteger(input.concurrency) || input.concurrency < 1 || input.concurrency > MAX_CANARY_CONCURRENCY) {
    throw new Error(`FAIL_CLOSED: concurrency must be an integer from 1 to ${MAX_CANARY_CONCURRENCY}.`);
  }
  if (!Number.isInteger(input.operationTimeoutMs) || input.operationTimeoutMs < 1 || input.operationTimeoutMs > MAX_OPERATION_TIMEOUT_MS) {
    throw new Error(`FAIL_CLOSED: operationTimeoutMs must be an integer from 1 to ${MAX_OPERATION_TIMEOUT_MS}.`);
  }
  if (input.operations.length < 1 || input.operations.length > MAX_CANARY_OPERATIONS) {
    throw new Error(`FAIL_CLOSED: bounded canary requires 1 to ${MAX_CANARY_OPERATIONS} operations.`);
  }
  if (typeof input.verifyResultReceipt !== 'function' || typeof input.verifyRecoveryReceipt !== 'function') {
    throw new Error('FAIL_CLOSED: authoritative operation and recovery receipt verifiers are required.');
  }
  const operationIds = new Set<string>();
  for (const operation of input.operations) {
    if (!operation.operationId.trim() || !operation.tenantId.trim()) {
      throw new Error('FAIL_CLOSED: every bounded-load operation requires operationId and tenantId.');
    }
    if (operationIds.has(operation.operationId)) {
      throw new Error(`FAIL_CLOSED: duplicate operationId ${operation.operationId}.`);
    }
    if (operation.expectFailure === true && !operation.expectedFailureCode?.trim()) {
      throw new Error(`FAIL_CLOSED: expected-failure operation ${operation.operationId} requires expectedFailureCode.`);
    }
    operationIds.add(operation.operationId);
  }
}

/**
 * Runs a deliberately bounded concurrency canary against a caller-supplied real
 * operation. A green result requires trusted callbacks to re-read every success
 * and the recovery receipt from an authoritative store. A returned audit ID or
 * tenant string is only echo consistency, never persistence proof.
 */
export async function runBoundedOperationalLoad(
  input: RunBoundedOperationalLoadInput,
): Promise<OperationalResilienceReport> {
  validateInput(input);
  const startedAt = performance.now();
  let nextIndex = 0;
  let active = 0;
  let peakConcurrency = 0;
  let completed = 0;
  let executorFulfilled = 0;
  let observedExactExpectedFailures = 0;
  let unexpectedExecutorFailures = 0;
  let unexpectedExecutorSuccesses = 0;
  let executorTimeouts = 0;
  let receiptVerificationTimeouts = 0;
  let tenantEchoMismatches = 0;
  let operationIdEchoMismatches = 0;
  let missingReturnedReceiptIds = 0;
  let duplicateReturnedReceiptIds = 0;
  let verifiedSuccessfulOperationReceipts = 0;
  let failedSuccessfulOperationReceipts = 0;
  const returnedReceiptIds = new Set<string>();
  const verificationAuthorities = new Set<string>();
  const executorLatencies: number[] = [];
  const timeoutObservations: TimeoutObservation[] = [];

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= input.operations.length) return;
      const operation = input.operations[index];
      const operationStartedAt = performance.now();
      let executorLatencyRecorded = false;
      active += 1;
      peakConcurrency = Math.max(peakConcurrency, active);
      try {
        const result = await executeWithTimeout(
          `executor:${operation.operationId}`,
          input.operationTimeoutMs,
          (signal) => input.execute(operation, signal),
          timeoutObservations,
        );
        executorLatencies.push(performance.now() - operationStartedAt);
        executorLatencyRecorded = true;
        executorFulfilled += 1;
        if (operation.expectFailure === true) unexpectedExecutorSuccesses += 1;
        if (result.operationId !== operation.operationId) operationIdEchoMismatches += 1;
        if (result.tenantId !== operation.tenantId) tenantEchoMismatches += 1;
        const returnedReceiptId = String(result.auditId ?? '').trim();
        if (!returnedReceiptId) {
          missingReturnedReceiptIds += 1;
          failedSuccessfulOperationReceipts += 1;
        } else {
          if (returnedReceiptIds.has(returnedReceiptId)) duplicateReturnedReceiptIds += 1;
          returnedReceiptIds.add(returnedReceiptId);
          try {
            const verification = await executeWithTimeout(
              `receipt-verifier:${operation.operationId}`,
              input.operationTimeoutMs,
              (signal) => input.verifyResultReceipt(operation, result, signal),
              timeoutObservations,
            );
            if (validVerification(
              verification,
              returnedReceiptId,
              operation.tenantId,
              operation.operationId,
            )) {
              verifiedSuccessfulOperationReceipts += 1;
              verificationAuthorities.add(verification.authority.trim());
            } else {
              failedSuccessfulOperationReceipts += 1;
            }
          } catch (error) {
            if (error instanceof ObservedOperationTimeout) receiptVerificationTimeouts += 1;
            failedSuccessfulOperationReceipts += 1;
          }
        }
      } catch (error) {
        if (!executorLatencyRecorded) executorLatencies.push(performance.now() - operationStartedAt);
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof ObservedOperationTimeout) executorTimeouts += 1;
        if (operation.expectFailure === true && message === operation.expectedFailureCode) {
          observedExactExpectedFailures += 1;
        } else {
          unexpectedExecutorFailures += 1;
        }
      } finally {
        active -= 1;
        completed += 1;
      }
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(input.concurrency, input.operations.length) },
    () => worker(),
  ));

  let recoveryExecutorFulfilled = false;
  let recoveryReceiptVerified = false;
  let recoveryDetail = 'Recovery executor or authoritative receipt verification did not pass.';
  try {
    const recoveryResult = await executeWithTimeout(
      'recovery-executor',
      input.operationTimeoutMs,
      input.recoveryProbe,
      timeoutObservations,
    );
    recoveryExecutorFulfilled = Boolean(
      recoveryResult.operationId.trim()
      && recoveryResult.tenantId.trim()
      && recoveryResult.auditId.trim()
      && !returnedReceiptIds.has(recoveryResult.auditId),
    );
    if (recoveryExecutorFulfilled) {
      try {
        const verification = await executeWithTimeout(
          'recovery-receipt-verifier',
          input.operationTimeoutMs,
          (signal) => input.verifyRecoveryReceipt(recoveryResult, signal),
          timeoutObservations,
        );
        recoveryReceiptVerified = validVerification(
          verification,
          recoveryResult.auditId,
          recoveryResult.tenantId,
          recoveryResult.operationId,
        );
        if (recoveryReceiptVerified) verificationAuthorities.add(verification.authority.trim());
        recoveryDetail = recoveryReceiptVerified
          ? `Recovery receipt ${recoveryResult.auditId} was re-read from ${verification.authority}.`
          : 'Recovery executor returned, but its authoritative receipt verifier did not confirm persistence.';
      } catch (error) {
        if (error instanceof ObservedOperationTimeout) receiptVerificationTimeouts += 1;
        recoveryDetail = error instanceof Error ? error.message : String(error);
      }
    }
  } catch (error) {
    if (error instanceof ObservedOperationTimeout) executorTimeouts += 1;
    recoveryDetail = error instanceof Error ? error.message : String(error);
  }
  const recoverySucceeded = recoveryExecutorFulfilled && recoveryReceiptVerified;

  if (timeoutObservations.length > 0) {
    await Promise.race([
      Promise.all(timeoutObservations.map((observation) => observation.settledPromise)),
      new Promise<void>((resolve) => setTimeout(resolve, ABORT_SETTLEMENT_GRACE_MS)),
    ]);
  }
  const settledWithinGrace = timeoutObservations.filter((observation) => observation.settled).length;
  const unsettledAfterAbortGrace = timeoutObservations.length - settledWithinGrace;

  const elapsedMs = performance.now() - startedAt;
  const expectedFailures = input.operations.filter((operation) => operation.expectFailure === true).length;
  const expectedSuccessfulOperationReceipts = executorFulfilled;
  const blockers: string[] = [];
  if (completed !== input.operations.length) blockers.push(`completed ${completed}/${input.operations.length} operations`);
  if (observedExactExpectedFailures !== expectedFailures) blockers.push(`observed ${observedExactExpectedFailures}/${expectedFailures} exact expected failures`);
  if (unexpectedExecutorFailures > 0) blockers.push(`${unexpectedExecutorFailures} unexpected executor failure(s)`);
  if (unexpectedExecutorSuccesses > 0) blockers.push(`${unexpectedExecutorSuccesses} injected-failure executor(s) unexpectedly fulfilled`);
  if (executorTimeouts > 0) blockers.push(`${executorTimeouts} executor invocation(s) timed out; late side effects are not excluded`);
  if (receiptVerificationTimeouts > 0) blockers.push(`${receiptVerificationTimeouts} authoritative receipt verifier invocation(s) timed out`);
  if (tenantEchoMismatches > 0) blockers.push(`${tenantEchoMismatches} returned tenant echo mismatch(es)`);
  if (operationIdEchoMismatches > 0) blockers.push(`${operationIdEchoMismatches} returned operation ID echo mismatch(es)`);
  if (missingReturnedReceiptIds > 0) blockers.push(`${missingReturnedReceiptIds} fulfilled executor result(s) lacked returned receipt IDs`);
  if (duplicateReturnedReceiptIds > 0) blockers.push(`${duplicateReturnedReceiptIds} duplicate returned receipt ID(s)`);
  if (verifiedSuccessfulOperationReceipts !== expectedSuccessfulOperationReceipts || failedSuccessfulOperationReceipts > 0) {
    blockers.push(`authoritative store verified ${verifiedSuccessfulOperationReceipts}/${expectedSuccessfulOperationReceipts} fulfilled executor receipt(s)`);
  }
  if (timeoutObservations.length > 0) blockers.push(`${timeoutObservations.length} timed invocation(s) prevent timeout-safety proof`);
  if (!recoverySucceeded) blockers.push(`post-failure recovery proof failed: ${recoveryDetail}`);

  const returnedFieldConsistencyProven = tenantEchoMismatches === 0
    && operationIdEchoMismatches === 0
    && missingReturnedReceiptIds === 0
    && duplicateReturnedReceiptIds === 0;
  const authoritativeReceiptPersistenceProven = verifiedSuccessfulOperationReceipts === expectedSuccessfulOperationReceipts
    && failedSuccessfulOperationReceipts === 0
    && recoveryReceiptVerified;
  const timeoutFreeExecutionProven = timeoutObservations.length === 0;
  const boundedCanaryProven = blockers.length === 0;
  return {
    status: boundedCanaryProven ? 'BOUNDED_CANARY_PROVEN' : 'BOUNDED_CANARY_BLOCKED',
    measuredAt: new Date().toISOString(),
    metrics: {
      scheduled: input.operations.length,
      completed,
      executorFulfilled,
      expectedFailures,
      observedExactExpectedFailures,
      unexpectedExecutorFailures,
      unexpectedExecutorSuccesses,
      executorTimeouts,
      receiptVerificationTimeouts,
      configuredConcurrency: input.concurrency,
      peakConcurrency,
      elapsedMs: Number(elapsedMs.toFixed(3)),
      completedOperationsPerSecond: Number((completed / Math.max(elapsedMs / 1_000, 0.001)).toFixed(3)),
      executorLatencyMs: {
        p50: percentile(executorLatencies, 0.50),
        p95: percentile(executorLatencies, 0.95),
        p99: percentile(executorLatencies, 0.99),
        max: Number(Math.max(...executorLatencies).toFixed(3)),
      },
    },
    returnedFieldConsistency: {
      tenantEchoMismatches,
      operationIdEchoMismatches,
      missingReturnedReceiptIds,
      duplicateReturnedReceiptIds,
      disclosure: 'These counters compare executor-returned fields with the request. They do not prove persistence or tenant isolation in storage.',
    },
    authoritativeReceiptVerification: {
      expectedSuccessfulOperationReceipts,
      verifiedSuccessfulOperationReceipts,
      failedSuccessfulOperationReceipts,
      authorities: [...verificationAuthorities].sort(),
      disclosure: 'Readiness depends on caller-supplied trusted verifiers re-reading each receipt from the authoritative governed store and binding receipt, tenant, and operation IDs; returned fields alone never pass this gate.',
    },
    recovery: {
      attempted: true,
      executorFulfilled: recoveryExecutorFulfilled,
      authoritativeReceiptVerified: recoveryReceiptVerified,
      succeeded: recoverySucceeded,
      detail: recoveryDetail,
    },
    timeoutSafety: {
      timeoutCount: timeoutObservations.length,
      abortSignalsDelivered: timeoutObservations.length,
      executorOrVerifierSettledWithinGrace: settledWithinGrace,
      unsettledAfterAbortGrace,
      abortSettlementGraceMs: ABORT_SETTLEMENT_GRACE_MS,
      lateSideEffectsExcluded: timeoutObservations.length === 0,
      timeoutContainmentClaimed: false,
      disclosure: timeoutObservations.length === 0
        ? 'No executor or receipt-verifier timeout occurred during this bounded canary.'
        : 'AbortSignal was delivered at timeout, but signal delivery cannot prove the executor stopped or exclude late side effects. Any timeout blocks readiness even when later settlement is observed.',
    },
    readiness: {
      boundedConcurrentLoadProven: boundedCanaryProven,
      settledInjectedFailureRecoveryProven: observedExactExpectedFailures === expectedFailures
        && unexpectedExecutorFailures === 0
        && unexpectedExecutorSuccesses === 0
        && timeoutFreeExecutionProven
        && recoverySucceeded,
      returnedFieldConsistencyProven,
      authoritativeTenantReceiptIsolationProven: authoritativeReceiptPersistenceProven,
      authoritativeReceiptPersistenceProven,
      timeoutFreeExecutionProven,
      financialProductionLoadReady: false,
      disclosure: 'This proves only the measured bounded local canary and only to the strength of its authoritative receipt verifiers. Financial-production readiness remains false and requires sustained representative load, live payment-processor validation, capacity targets, recovery objectives, monitoring, and an operator-approved release gate.',
    },
    blockers,
  };
}
