// The studio project's seat in the governed turn (governed-conversation-service.ts). Claimed before the
// research/build lanes so "go find tools to make a game…" is a project, and answered deterministically.
//
// Who may do what (the same rules as every other lane):
//   • start: the owner starts it; a caller that may only propose (a local program under enforcement) gets a
//     proposal the owner must confirm; an unverified voice gets the owner-required line and nothing starts;
//   • status / stop: the owner's background work is the owner's business, so an unverified voice is never
//     answered from the store (the turn falls through to the public lanes exactly as before).
import { activeBackgroundTasks } from '../background-task-registry.js';
import { canPropose, mayCommitLegacy, type Principal } from '../control-surface/contracts.js';
import { parseStudioFollowUp, parseStudioGoal, type StudioGoalIntent } from './intent.js';
import { proposeStudioProjectStart, reaskWaitingInstall, startStudioProject, stopStudioProject } from './runner.js';
import { speakStudioStatus } from './status.js';
import { ACTIVE_STATUSES, listStudioProjects } from './store.js';

export type StudioTurnClaim =
  | { kind: 'start'; intent: StudioGoalIntent }
  | { kind: 'status'; scope: 'bare' | 'project' | 'list' }
  | { kind: 'stop' };

export const STUDIO_OWNER_REQUIRED_LINE = 'Only my owner can start a background project. Nothing was started.';

export function claimStudioTurn(input: { tenantId: string; transcript: string; unverifiedVoice: boolean }): StudioTurnClaim | null {
  const goal = parseStudioGoal(input.transcript);
  if (goal) return { kind: 'start', intent: goal };
  if (input.unverifiedVoice) return null;
  const follow = parseStudioFollowUp(input.transcript);
  if (!follow) return null;
  const projects = listStudioProjects(input.tenantId);
  const active = projects.filter((p) => ACTIVE_STATUSES.has(p.status) || p.status === 'proposed');
  if (follow.kind === 'stop') return active.length ? follow : null;
  // "what are you working on" stays with the background-task lane unless a project is actually running;
  // a bare "status" or "how's the project going" answers from the latest project.
  if (follow.scope === 'list') return active.length ? follow : null;
  return projects.length ? follow : null;
}

export interface StudioTurnAnswer { spoken: string; projectId: string | null; started: boolean }

export async function answerStudioTurn(claim: StudioTurnClaim, ctx: {
  tenantId: string; userId: string; conversationId: string; principal: Principal | null | undefined; unverifiedVoice: boolean;
}): Promise<StudioTurnAnswer> {
  if (claim.kind === 'start') {
    if (ctx.unverifiedVoice) return { spoken: STUDIO_OWNER_REQUIRED_LINE, projectId: null, started: false };
    if (mayCommitLegacy(ctx.principal)) {
      const r = startStudioProject(claim.intent, { tenantId: ctx.tenantId, userId: ctx.userId, conversationId: ctx.conversationId, principal: ctx.principal ?? null });
      return { spoken: r.spoken, projectId: r.project.id, started: true };
    }
    if (ctx.principal && canPropose(ctx.principal)) {
      const r = await proposeStudioProjectStart(claim.intent, { tenantId: ctx.tenantId, userId: ctx.userId, conversationId: ctx.conversationId, principal: ctx.principal });
      return { spoken: r.spoken, projectId: r.project.id, started: false };
    }
    return { spoken: STUDIO_OWNER_REQUIRED_LINE, projectId: null, started: false };
  }
  if (claim.kind === 'stop') return { spoken: stopStudioProject(ctx.tenantId, ctx.principal), projectId: null, started: false };

  const projects = listStudioProjects(ctx.tenantId);
  const project = projects.find((p) => ACTIVE_STATUSES.has(p.status) || p.status === 'proposed') ?? projects[0];
  if (!project) return { spoken: 'No studio project yet.', projectId: null, started: false };
  const others = activeBackgroundTasks(ctx.tenantId).length;
  let spoken = speakStudioStatus(project, Date.now(), others);
  const reask = await reaskWaitingInstall(project, ctx.principal, ctx.conversationId).catch(() => null);
  if (reask) spoken = `${spoken} ${reask}`;
  return { spoken, projectId: project.id, started: false };
}
