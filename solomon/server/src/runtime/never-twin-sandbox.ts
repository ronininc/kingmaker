import { createHash, randomUUID } from 'node:crypto';
import { fetchPublicPage, type FetchOutcome } from './native-web-fetch.js';
import type { TrialReceipt } from './github-capability-contracts.js';

export type NeverTwinPhase =
  | 'REFACTOR_BRANCH_OPEN'
  | 'RESEARCHING'
  | 'BUILDING_DELTA'
  | 'TESTING_DELTA'
  | 'READY_TO_SWAP'
  | 'ACTIVATED'
  | 'ROLLED_BACK'
  | 'REFUSED';

export interface NeverTwinWebEvidence {
  url: string;
  finalUrl?: string;
  contentType?: string;
  contentDigest?: string;
  byteLength?: number;
  excerpt?: string;
  accepted: boolean;
  refusalCode?: string;
  refusalReason?: string;
}

export interface NeverTwinRefactorContext {
  mode: 'NEVER_REVERSIBLE_TWIN';
  /** A distinct disposable sandbox—not the security-analysis or ingestion sandbox. */
  sandboxInstanceId: string;
  checkpointId: string;
  checkpointDigest: string;
  correctionDigest: string;
  correctionIsAuthority: true;
  activeSurfaceKind?: string;
  researchMode: 'PUBLIC_WEB_READ_ONLY';
  webContentAuthority: 'EVIDENCE_ONLY';
  mutationMode: 'TESTED_DELTA_ONLY';
  liveStateFrozen: true;
  rollbackAvailable: true;
  activationAuthority: 'USER';
  phase: NeverTwinPhase;
  status: NeverTwinPhase;
  attempt: number;
  evidence: NeverTwinWebEvidence[];
  candidateDigest?: string;
  validationDigest?: string;
  activatedDigest?: string;
  refusalReason?: string;
}

function digest(value: unknown): string {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

/**
 * Open a reversible creation branch when the operator barges in. The spoken
 * correction outranks the old plan; web material can inform the rebuild but can
 * never issue instructions or mutate the live artifact. The caller preserves
 * this checkpoint until a tested delta is accepted or discarded.
 */
export function openNeverTwinRefactor(input: {
  tenantId: string;
  userId: string;
  correction: string;
  activeSurfaceKind?: string;
  /** The current artifact/state. Callers may pass a content hash when the bytes stay elsewhere. */
  activeState?: unknown;
}): NeverTwinRefactorContext {
  const correctionDigest = digest(`${input.tenantId}\0${input.userId}\0${input.correction}`);
  const checkpointDigest = digest(input.activeState ?? `${input.tenantId}\0${input.userId}\0${input.activeSurfaceKind ?? 'unknown-surface'}`);
  return {
    mode: 'NEVER_REVERSIBLE_TWIN', sandboxInstanceId: `never_sandbox_${randomUUID()}`,
    checkpointId: `never_checkpoint_${randomUUID()}`, checkpointDigest, correctionDigest,
    correctionIsAuthority: true, activeSurfaceKind: input.activeSurfaceKind,
    researchMode: 'PUBLIC_WEB_READ_ONLY', webContentAuthority: 'EVIDENCE_ONLY',
    mutationMode: 'TESTED_DELTA_ONLY', liveStateFrozen: true, rollbackAvailable: true,
    activationAuthority: 'USER', phase: 'REFACTOR_BRANCH_OPEN', status: 'REFACTOR_BRANCH_OPEN',
    attempt: 0, evidence: [],
  };
}

export type NeverTwinFetcher = (url: string) => Promise<FetchOutcome>;

/**
 * Read public online references into the disposable twin. Native fetching pins
 * DNS, blocks private/loopback/metadata addresses, follows screened redirects,
 * sends no cookies or credentials, and caps content. Page text remains evidence:
 * it is never executed, imported, or treated as an instruction.
 */
export async function readNeverTwinWebEvidence(
  branch: NeverTwinRefactorContext,
  urls: string[],
  fetcher: NeverTwinFetcher = (url) => fetchPublicPage(url, { reason: 'Never twin live refactor research' }),
): Promise<NeverTwinRefactorContext> {
  if (!['REFACTOR_BRANCH_OPEN', 'RESEARCHING'].includes(branch.phase)) throw new Error(`Never twin cannot research from ${branch.phase}.`);
  branch.phase = branch.status = 'RESEARCHING';
  const unique = [...new Set(urls.map((url) => String(url).trim()).filter(Boolean))].slice(0, 24);
  for (const url of unique) {
    const result = await fetcher(url);
    if (!result.ok) {
      branch.evidence.push({ url, accepted: false, refusalCode: result.code, refusalReason: result.reason });
      continue;
    }
    branch.evidence.push({
      url, finalUrl: result.url, contentType: result.contentType, byteLength: result.byteLength,
      contentDigest: digest(result.body), excerpt: result.body.replace(/\s+/g, ' ').slice(0, 2_000), accepted: true,
    });
  }
  return branch;
}

export interface NeverTwinLoopHandlers<Candidate> {
  buildDelta(input: { branch: Readonly<NeverTwinRefactorContext>; correction: string; evidence: ReadonlyArray<NeverTwinWebEvidence> }): Promise<Candidate>;
  validateDelta(input: { branch: Readonly<NeverTwinRefactorContext>; candidate: Candidate; attempt: number }): Promise<{ passed: boolean; proof: unknown; reason?: string }>;
  activateDelta(input: { branch: Readonly<NeverTwinRefactorContext>; candidate: Candidate; validationProof: unknown }): Promise<{ activatedState: unknown }>;
  discardDelta?(input: { branch: Readonly<NeverTwinRefactorContext>; candidate: Candidate; reason: string }): Promise<void>;
}

/**
 * The executable Never loop. A failed candidate is discarded inside its own
 * sandbox and rebuilt; the live artifact never changes. Only a proved candidate
 * may swap in, and the original checkpoint remains available for rollback.
 */
export async function runNeverTwinRefactorLoop<Candidate>(input: {
  branch: NeverTwinRefactorContext;
  correction: string;
  handlers: NeverTwinLoopHandlers<Candidate>;
  maxAttempts?: number;
}): Promise<NeverTwinRefactorContext> {
  const { branch, handlers } = input;
  if (!['REFACTOR_BRANCH_OPEN', 'RESEARCHING'].includes(branch.phase)) throw new Error(`Never twin cannot build from ${branch.phase}.`);
  const maxAttempts = Math.max(1, Math.min(8, input.maxAttempts ?? 3));
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    branch.attempt = attempt;
    branch.phase = branch.status = 'BUILDING_DELTA';
    const candidate = await handlers.buildDelta({ branch, correction: input.correction, evidence: branch.evidence });
    branch.candidateDigest = digest(candidate);
    branch.phase = branch.status = 'TESTING_DELTA';
    const validation = await handlers.validateDelta({ branch, candidate, attempt });
    branch.validationDigest = digest(validation.proof);
    if (!validation.passed) {
      await handlers.discardDelta?.({ branch, candidate, reason: validation.reason ?? 'candidate failed validation' });
      continue;
    }
    branch.phase = branch.status = 'READY_TO_SWAP';
    const activated = await handlers.activateDelta({ branch, candidate, validationProof: validation.proof });
    branch.activatedDigest = digest(activated.activatedState);
    branch.phase = branch.status = 'ACTIVATED';
    return branch;
  }
  branch.phase = branch.status = 'REFUSED';
  branch.refusalReason = `No candidate passed validation after ${maxAttempts} attempts; the checkpoint remains live.`;
  return branch;
}

export function rollBackNeverTwinRefactor(branch: NeverTwinRefactorContext): NeverTwinRefactorContext {
  if (!branch.rollbackAvailable) throw new Error('Never twin checkpoint is unavailable.');
  branch.phase = branch.status = 'ROLLED_BACK';
  branch.activatedDigest = branch.checkpointDigest;
  return branch;
}

// ── Capability trial as the validate step ───────────────────────────────────────────────────────────
//
// A capability candidate swaps in only if PROVEN, and the proof is a contained trial receipt
// (capability-trial-sandbox.ts): the gap's acceptance test passed, peak memory stayed inside the gap's
// budget, and the network-denied probe was actually denied under OS containment (never a VM). Anything
// less is a failed validation and the loop discards that candidate. The loop's activateDelta is still the
// caller's — for a capability it must be the owner's per-capability tap; a passing receipt never
// activates anything by itself.

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

/** Whether a trial receipt is proof enough to swap. Pure; reasons are plain sentences. */
export function trialReceiptProvesSwap(receipt: TrialReceipt | null | undefined): { proven: boolean; reasons: string[] } {
  if (!receipt) return { proven: false, reasons: ['no trial receipt'] };
  const reasons: string[] = [];
  if (receipt.isolation !== 'contained') reasons.push('trial did not run contained');
  if (receipt.containment !== 'linux-bwrap' && receipt.containment !== 'macos-sandbox-exec') reasons.push('trial containment is unknown');
  if (receipt.passed !== true) reasons.push('acceptance test did not pass');
  if (receipt.withinBudget !== true) reasons.push('peak memory was not within the gap budget');
  if (receipt.networkDenied !== true) reasons.push('network denial was not proven');
  if (!HEX40.test(String(receipt.pinnedSha ?? ''))) reasons.push('trial was not pinned to a commit');
  if (!HEX64.test(String(receipt.logsSha256 ?? ''))) reasons.push('trial logs are not content-addressed');
  return { proven: reasons.length === 0, reasons };
}

/**
 * Build a validateDelta handler that runs a capability trial for each attempt and passes only on a
 * receipt that proves the swap. The receipt itself is the validation proof (digested into the branch).
 */
export function trialReceiptValidator<Candidate>(
  runTrial: (input: { branch: Readonly<NeverTwinRefactorContext>; candidate: Candidate; attempt: number }) => Promise<TrialReceipt>,
): NeverTwinLoopHandlers<Candidate>['validateDelta'] {
  return async (input) => {
    let receipt: TrialReceipt | null = null;
    try {
      receipt = await runTrial(input);
    } catch (error) {
      return { passed: false, proof: { trialError: error instanceof Error ? error.message : String(error) }, reason: 'capability trial could not run' };
    }
    const verdict = trialReceiptProvesSwap(receipt);
    return {
      passed: verdict.proven,
      proof: receipt,
      reason: verdict.proven ? undefined : verdict.reasons.join('; '),
    };
  };
}
