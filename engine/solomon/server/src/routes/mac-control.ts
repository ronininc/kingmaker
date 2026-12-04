import { Router, type Request, type Response } from 'express';
import { parseMacControlIntent } from '../runtime/mac-control-intent.js';
import { buildGhostControlAction, runGhostControlAction } from '../runtime/ghost-control-actuator.js';
import { GhostControlSession } from '../runtime/ghost-control-mcp-client.js';
import type { DeviceAction } from '../runtime/device-action-governance.js';
import { deviceActionLedgerSink } from '../runtime/device-action-ledger.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  CS_KEYS, getControlService,
  type ActionBroker, type AppDirectory, type EffectModel, type PrincipalVerifier, type ToolCall,
} from '../runtime/control-surface/contracts.js';
import { isMacEnabled } from '../runtime/control-surface/providers/mac/settings-store.js';
import { macToolDescriptor } from '../runtime/control-surface/providers/mac/mac-provider.js';
import { GhostMacBackend, ghostAddressFor } from '../runtime/control-surface/providers/mac/ghost-backend.js';
import { matchElements, treeHash } from '../runtime/control-surface/providers/mac/backend.js';
import { ensureMacControlContinuation, MAC_CONTROL_ORIGIN } from '../runtime/control-surface/providers/mac/mac-control-continuation.js';
import { isMoneyVerdict } from '../runtime/control-surface/authority/money-policy.js';
import type { MoneyProposeInput } from '../runtime/control-surface/authority/broker.js';
import { logger } from '../utils/logging.js';

// GENERAL native-macOS control, cockpit-facing — TWO-PHASE (WP3 retrofit).
//
// Phase 1 (this route): parse the intent, run ONLY the benign steps (bring the app forward, read it),
// stop at the committing click with pinned evidence, and PROPOSE it to the broker (origin 'mac-control',
// plannerSource 'legacy_lane', tier from the EffectModel, requester from the PrincipalVerifier).
// Phase 2 (the 'mac-control' continuation, run by the broker after the owner confirms): re-read the
// screen, refuse on drift, commit exactly once, ledger every step.
// A client-asserted `confirmed:true` is refused (400 confirm_via_proposal): confirmation is a broker
// decision, never a request flag. No broker/effect/verifier registered → 503 (fail closed).
// Mounted ROOT-only in index.ts; the enable is the mac provider's (cs_mac_settings, typed settings
// route), with SOLOMON_DEVICE_MAC_CONTROL_ENABLED kept as the legacy override.
export const macControlRouter = Router();

async function resolveAction(body: Record<string, unknown>): Promise<{ action?: DeviceAction; recognized: boolean; reason: string; candidates?: string[] }> {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  let out: { action?: DeviceAction; recognized: boolean; reason: string };
  if (text) {
    const parsed = parseMacControlIntent(text);
    out = { action: parsed.action, recognized: parsed.recognized, reason: parsed.reason };
  } else {
    const app = typeof body.app === 'string' ? body.app.trim() : '';
    if (!app) return { recognized: false, reason: 'Provide { text } (natural language) or { app, target? }.' };
    const element = typeof body.target === 'string' ? body.target.trim() : '';
    if (element) {
      const action = buildGhostControlAction({
        app, elementId: element,
        describe: typeof body.describe === 'string' && body.describe.trim() ? body.describe.trim() : `click "${element}" in ${app}`,
        intent: `control ${app}`,
        verifyText: typeof body.verifyText === 'string' && body.verifyText.trim() ? body.verifyText.trim() : undefined,
      });
      out = { action, recognized: true, reason: `Structured action for ${app}.` };
    } else {
      out = {
        action: { surface: 'mac_app', appTarget: app, intent: `open ${app}`, steps: [
          { kind: 'navigate', describe: `bring ${app} to the front`, target: app },
          { kind: 'read', describe: `inspect the ${app} accessibility tree` },
        ] },
        recognized: true, reason: `Open + inspect ${app} — perception only.`,
      };
    }
  }
  // Prefer the installed-app directory over the parser's guess: an app that is not installed is not a target.
  const dir = getControlService<AppDirectory>(CS_KEYS.appDirectory);
  if (out.recognized && out.action && dir) {
    const r = await dir.resolveApp(out.action.appTarget);
    if (!r.app) return { recognized: false, reason: `No installed app matches "${out.action.appTarget}".`, candidates: r.candidates };
    const from = out.action.appTarget;
    out.action = { ...out.action, appTarget: r.app, steps: out.action.steps.map((s) => (s.kind === 'navigate' && s.target === from ? { ...s, target: r.app!, describe: `bring ${r.app} to the front` } : s)) };
  }
  return out;
}

macControlRouter.post('/', async (req: Request, res: Response, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.confirmed === true) {
    return res.status(400).json({ ok: false, error: 'confirm_via_proposal', reason: 'A click is confirmed through its proposal (the owner\'s yes, or Confirm on the screen), never by a request flag. Nothing was done.' });
  }
  let tenantId: string;
  try { tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true }); }
  catch (error) { if (sendTenantAccessDenied(res, error)) return; return next(error); }
  const account = (res.locals as { authSession?: { account?: { id?: string } } }).authSession?.account;
  const userId = String(account?.id ?? 'unknown');

  if (!isMacEnabled(tenantId)) {
    return res.status(409).json({ ok: false, error: 'mac_control_disabled', reason: 'Mac control is off. Turn it on in Settings (typed confirmation); SOLOMON_DEVICE_MAC_CONTROL_ENABLED=false forces it off.' });
  }
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!broker || !effect || !verifier) {
    return res.status(503).json({ ok: false, error: 'authority_unavailable', reason: 'The confirmation authority is not running, so no Mac action can be proposed.' });
  }

  let session: GhostControlSession | null = null;
  try {
    const { action, recognized, reason, candidates } = await resolveAction(body);
    if (!recognized || !action) return res.status(400).json({ ok: false, error: 'unrecognized_intent', reason, ...(candidates ? { candidates } : {}) });

    const sink = deviceActionLedgerSink(tenantId, userId);
    session = new GhostControlSession();
    const run = await runGhostControlAction(action, { audit: sink, session });
    if (!run.ghostAvailable) return res.status(503).json({ ok: false, error: 'ghost_control_unavailable', reason: run.reason });
    logger.info('mac-control', `${action.intent.slice(0, 120)} -> ${run.phase}`, { phase: run.phase, pendingStep: run.pendingStep });
    if (run.phase !== 'AWAITING_CONFIRM') {
      // Perception-only completed, or refused/failed before any commit: nothing to propose.
      return res.status(run.phase === 'REFUSED' ? 403 : 200).json({ ok: run.phase !== 'FAILED', phase: run.phase, data: { recognized, planReason: reason, action, run } });
    }

    // The checkpoint the operator is being shown: frontmost app/pid, the tree hash, the ONE target.
    const step = action.steps[run.pendingStep];
    const backend = new GhostMacBackend({ session });
    const front = await backend.frontmost();
    const nodes = front ? await backend.observe({ app: front.app }) : [];
    if (!front) {
      return res.status(503).json({ ok: false, error: 'frontmost_unavailable', spoken: 'I can\'t read which app is in front, so I won\'t propose a click I can\'t pin to what you see.' });
    }
    // The click is pinned to the app the owner is SHOWN (front.app: the summary, expectApp, the before-hash
    // and the uniqueness proof all come from its tree). A requested app that is not that frontmost app (its
    // focus failed, or its directory name differs from ghost_context's process name) is never proposed:
    // ghost_click scopes to an app, so a click sent to the requested app could press a contains-match
    // control there that the owner never saw.
    if (front.app.trim().toLowerCase() !== action.appTarget.trim().toLowerCase()) {
      return res.status(409).json({
        ok: false, phase: 'REFUSED', error: 'target_not_frontmost',
        spoken: `${action.appTarget} is not the app in front (${front.app} is), so I won't propose a click there; nothing was clicked.`,
        data: { requestedApp: action.appTarget, frontmostApp: front.app },
      });
    }
    const found = matchElements(nodes, { label: String(step?.target ?? '') });
    if (found.status !== 'FOUND') {
      return res.status(409).json({
        ok: false, phase: 'NEEDS_DISAMBIGUATION', error: 'target_not_unique',
        spoken: found.status === 'AMBIGUOUS' ? `More than one control matches "${step?.target}". Which one?` : `I can't find "${step?.target}" on screen.`,
        candidates: found.candidates.map((c) => ({ label: c.label, role: c.role, ref: c.ref })),
      });
    }
    const node = found.node!;
    // Never propose a click the commit cannot address to this ONE element (see ghostAddressFor).
    if (!ghostAddressFor(node, nodes)) {
      return res.status(409).json({
        ok: false, phase: 'REFUSED', error: 'target_not_addressable',
        spoken: `"${node.label}" has no unique id and another control's name or id matches it, so I can't press it safely; nothing was clicked.`,
        candidates: nodes.filter((n) => n.label.toLowerCase().includes(node.label.toLowerCase()) || (n.identifier ?? '').toLowerCase() === node.label.toLowerCase() || (!!node.identifier && (n.identifier ?? '').toLowerCase() === node.identifier.toLowerCase())).map((c) => ({ label: c.label, role: c.role, ref: c.ref })),
      });
    }
    const args: Record<string, unknown> = { app: front.app, label: node.label, role: node.role, stepIndex: run.pendingStep, expectApp: front.app };
    if (typeof front.pid === 'number') args.expectPid = front.pid;
    const toolCall: ToolCall = { toolId: 'mac.click', args, expect: step?.verifyText ?? null, rationale: action.intent.slice(0, 200) };
    const descriptor = macToolDescriptor('mac.click')!;
    const verdict = effect.classify(descriptor, toolCall, { appName: front.app, targetLabel: node.label, targetRole: node.role });
    const requester = verifier.fromHttpRequest(req, { tenantId, userId });
    ensureMacControlContinuation(broker);
    const proposeInput: MoneyProposeInput = {
      tenantId, userId, conversationId: typeof body.conversationId === 'string' ? body.conversationId : null,
      origin: MAC_CONTROL_ORIGIN, toolCall, descriptor, verdict,
      summary: `Click "${node.label}" in ${front.app}.`,
      evidence: {
        screenshotUrl: run.liveEvidence?.previewUrl || undefined, beforeHash: treeHash(front, nodes),
        targetApp: front.app, targetPid: front.pid ?? undefined, targetLabel: node.label, targetRole: node.role, targetRef: node.ref,
      },
      requester, plannerSource: 'legacy_lane',
    };
    // A money-tier click (SOLOMON_MONEY_POLICY=spoken-second-confirm) binds its amount and payee from the window
    // the owner is shown ('Total: $42.00', 'Pay to: Acme'); with neither determinable the broker refuses it.
    if (isMoneyVerdict(verdict)) proposeInput.moneyLabels = nodes.map((n) => n.label).filter((l) => typeof l === 'string' && l.length > 0).slice(0, 400);
    const decision = await broker.propose(proposeInput);
    if (decision.kind === 'PROPOSED') {
      return res.json({ ok: true, phase: 'AWAITING_CONFIRM', proposalId: decision.proposal.proposalId, spoken: decision.spoken, data: { recognized, planReason: reason, action, run } });
    }
    if (decision.kind === 'NEEDS_OWNER') return res.status(403).json({ ok: false, phase: 'NEEDS_OWNER', spoken: decision.spoken });
    if (decision.kind === 'REFUSED') return res.status(403).json({ ok: false, phase: 'REFUSED', reason: decision.reason, spoken: decision.spoken });
    // An AUTO approval is never how this lane commits: it only commits through a confirmed proposal.
    return res.status(409).json({ ok: false, phase: 'REFUSED', error: 'auto_approval_not_accepted', spoken: 'I only click here after you confirm the proposal; nothing was clicked.' });
  } catch (error) { next(error); }
  finally { if (session) await session.close(); }
});
