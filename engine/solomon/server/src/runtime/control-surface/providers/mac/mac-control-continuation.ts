// 'mac-control' CONTINUATION — the ONLY way the legacy cockpit Mac-control lane commits (WP3).
//
// POST /api/device/mac-control runs the benign steps and PROPOSES the click to the broker. When the
// owner confirms (a verified-voice yes or a typed/on-screen Confirm), the broker mints a single-use
// approval and runs this continuation exactly once. It:
//   1. consumes the approval (bound to mac.click + argsHash) — a reused or foreign approval does nothing;
//   2. refuses a proposal whose app is not its pinned expectApp (the click is bound to the app the owner saw);
//      brings that SAME process (expectApp + expectPid) back to the front when the owner has since moved to
//      another app (losing focus is not drift), then RE-READS the screen and refuses on drift: the app quit
//      or has another pid, a changed tree (the before-hash the operator saw), or a target that no longer
//      resolves uniquely by the same label and role → "The screen changed since I showed you; nothing was clicked.";
//   3. commits exactly ONE step through the governed executor, addressing the re-found element by a UNIQUE id (or
//      by a label no other control contains or carries as its id — otherwise it refuses: target_not_addressable), with
//      every step hash-chained into the ledger (deviceActionLedgerSink(tenant, approver));
//   4. reports verified only when the expected text newly appeared, and records the recipe only then.
import { argsHashOf, type ActionBroker, type ActionProposal, type ContinuationResult, type Principal, type ProposalContinuation } from '../../contracts.js';
import { matchElements, treeHash } from './backend.js';
import { GhostMacBackend, ghostAddressFor } from './ghost-backend.js';
import { DRIFT_SPOKEN } from './mac-provider.js';
import { GhostControlSession } from '../../../ghost-control-mcp-client.js';
import { runGhostControlAction, type GhostSessionFactory } from '../../../ghost-control-actuator.js';
import { deviceActionLedgerSink, type DeviceActionAuditSink } from '../../../device-action-ledger.js';
import { recordProvenMacAction } from '../../../mac-control-recipe.js';
import type { DeviceAction } from '../../../device-action-governance.js';

export const MAC_CONTROL_ORIGIN = 'mac-control';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function refusalRow(sink: DeviceActionAuditSink, proposal: ActionProposal, detail: string): void {
  const a = proposal.toolCall.args ?? {};
  sink.record({
    phase: 'REFUSED', surface: 'mac_app', appTarget: str(a.app), intent: proposal.summary.slice(0, 400),
    stepIndex: typeof a.stepIndex === 'number' ? a.stepIndex : -1, kind: 'click', risk: 'COMMITTING', describe: `click "${str(a.label)}"`,
    confirmed: true, landed: null, detail, evidenceUrl: proposal.evidence?.screenshotUrl ?? null, changeSummary: null,
  });
}

export function createMacControlContinuation(deps: { broker: () => ActionBroker | undefined; sessionFactory?: GhostSessionFactory }): ProposalContinuation {
  return async (proposal: ActionProposal, approvalId: string, principal: Principal): Promise<ContinuationResult> => {
    const call = proposal.toolCall;
    const a = call.args ?? {};
    const sink = deviceActionLedgerSink(proposal.tenantId, principal.userId);
    // The click is bound to the app the owner was shown: a proposal must pin expectApp, and its app must BE
    // that pinned app (never a different requested app the commit would send ghost_click to).
    if (call.toolId !== 'mac.click' || !str(a.label) || !str(a.app) || !str(a.expectApp)
      || str(a.app).trim().toLowerCase() !== str(a.expectApp).trim().toLowerCase()) {
      refusalRow(sink, proposal, 'malformed mac-control proposal');
      return { spoken: 'That request was malformed; nothing was clicked.', status: 'REFUSED', verified: false };
    }
    const broker = deps.broker();
    const consumed = broker ? broker.consumeApproval({ tenantId: proposal.tenantId, approvalId, toolId: call.toolId, argsHash: argsHashOf(call) }) : { ok: false, reason: 'authority_unavailable' };
    if (!consumed.ok) {
      refusalRow(sink, proposal, `approval refused: ${consumed.reason}`);
      return { spoken: 'That approval is not valid any more; nothing was clicked.', status: 'REFUSED', verified: false };
    }

    const session = (deps.sessionFactory ?? (() => new GhostControlSession()))();
    try {
      const backend = new GhostMacBackend({ session });
      const drift = (why: string): ContinuationResult => {
        refusalRow(sink, proposal, `target_drift: ${why}`);
        return { spoken: DRIFT_SPOKEN, status: 'FAILED', verified: false, data: { reason: 'target_drift', why } };
      };
      // Losing focus is not drift: the owner may have moved to another app since the proposal. Bring the SAME
      // process (expectApp + expectPid) back to the front first; a quit app, a new pid or a declined
      // activation is drift. Everything below then re-reads that app as before (tree hash, unique target).
      const refocus = await backend.refocus({ app: str(a.expectApp), pid: typeof a.expectPid === 'number' ? a.expectPid : null });
      if (refocus.status !== 'OK') return drift(String((refocus.data as { why?: string } | undefined)?.why ?? refocus.detail));
      const front = await backend.frontmost();
      const nodes = front ? await backend.observe({ app: front.app }) : [];
      if (!front) return drift('the frontmost app could not be read');
      if (str(a.expectApp) && front.app.toLowerCase() !== str(a.expectApp).toLowerCase()) return drift(`frontmost is ${front.app}, not ${str(a.expectApp)}`);
      if (typeof a.expectPid === 'number' && front.pid !== null && front.pid !== a.expectPid) return drift(`pid ${front.pid} is not ${a.expectPid}`);
      if (proposal.evidence?.beforeHash && treeHash(front, nodes) !== proposal.evidence.beforeHash) return drift('the window contents changed');
      const found = matchElements(nodes, { label: str(a.label), role: str(a.role) || undefined });
      if (found.status !== 'FOUND') return drift(`"${str(a.label)}" no longer resolves to exactly one control`);
      const node = found.node!;
      if (proposal.evidence?.targetRef && node.ref !== proposal.evidence.targetRef) return drift('the target element changed');
      if (node.secure) { refusalRow(sink, proposal, 'secure field'); return { spoken: 'That is a secure field; I never act on it.', status: 'REFUSED', verified: false }; }

      // Address the ONE re-found element exactly as GhostMacBackend.click does: by an identifier no other control
      // shares (duplicate AXIdentifiers are common), or by label only when no other control's label
      // contains it AND no other control's identifier equals it. ghost_click resolves an exact id first and
      // a label as a contains-match, so a confirmed "Send" addressed by label could press "Send Later" (or
      // a role-filtered-out control whose id is "send") — refuse instead of guessing.
      const address = ghostAddressFor(node, nodes);
      if (!address) {
        refusalRow(sink, proposal, `target_not_addressable: "${node.label}" has no unique id and another control's label contains it or id equals it`);
        return { spoken: `I can't press "${node.label}" safely: it has no unique id and another control's name or id matches it; nothing was clicked.`, status: 'REFUSED', verified: false, data: { reason: 'target_not_addressable' } };
      }

      const stepIndex = typeof a.stepIndex === 'number' ? a.stepIndex : 2;
      const expect = typeof call.expect === 'string' && call.expect.trim() ? call.expect.trim() : undefined;
      // Commit to the OBSERVED frontmost app (already proven equal to expectApp above), never str(a.app):
      // the address was proven unique only in this app's tree.
      const app = front.app;
      const action: DeviceAction = {
        surface: 'mac_app', appTarget: app, intent: proposal.summary.slice(0, 400),
        steps: [
          { kind: 'navigate', describe: `bring ${app} to the front`, target: app },
          { kind: 'read', describe: `inspect the ${app} accessibility tree` },
          { kind: 'click', describe: `click "${node.label}" in ${app}`, target: address, verifyText: expect },
        ],
      };
      // `money`: under SOLOMON_MONEY_POLICY=spoken-second-confirm a money control ('Pay $42') is pressed only on a
      // money approval (yes + spoken second confirmation), claimed once; the actuator ignores it otherwise.
      const run = await runGhostControlAction(action, { confirmed: true, confirmStepIndex: 2, resumeFrom: 2, audit: sink, session, money: { tenantId: proposal.tenantId, approvalId } });
      if (!run.ghostAvailable) return { spoken: 'The Mac control server is not available; nothing was clicked.', status: 'FAILED', verified: false, data: { run } };
      if (run.phase !== 'COMPLETED' || !run.applied) return { spoken: `I couldn't click "${node.label}": ${run.reason}`, status: 'FAILED', verified: false, data: { run } };
      const verified = /^verified:/i.test(run.appliedDetail ?? '');
      if (verified) {
        try { recordProvenMacAction(action.intent, { ...action, steps: action.steps.map((st, i) => (i === 2 ? { ...st, target: node.label } : st)) }, run); } catch { /* learning is best-effort */ }
      }
      return {
        spoken: verified ? `Clicked "${node.label}" in ${app}. I can see it worked.` : `I clicked "${node.label}" in ${app}, but I couldn't confirm it landed.`,
        status: 'EXECUTED', verified, data: { run, stepIndex },
      };
    } finally {
      await session.close();
    }
  };
}

const wired = new WeakSet<object>();
/** Register the continuation on a broker once (idempotent). */
export function ensureMacControlContinuation(broker: ActionBroker, deps: { sessionFactory?: GhostSessionFactory } = {}): void {
  if (wired.has(broker)) return;
  broker.registerContinuation(MAC_CONTROL_ORIGIN, createMacControlContinuation({ broker: () => broker, sessionFactory: deps.sessionFactory }));
  wired.add(broker);
}
