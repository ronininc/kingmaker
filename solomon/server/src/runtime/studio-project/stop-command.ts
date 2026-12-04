// "stop the project" is a COMMAND, not a reply. The broker's reply grammar (frozen contracts.ts) reads any short
// utterance with "stop" in it as cancelling whatever is pending, because cancelling is the safe direction. With a
// project's install ask pending, "stop the project" therefore cancelled the ask and left the project running
// ("Cancelled. Nothing was changed.", measured live 2026-10-07). The turn interceptor asks this first: while a
// project is active, a project stop goes to the studio lane, which stops the project AND cancels its asks, so the
// result is still the safe direction, only complete. Light on purpose: grammar and the store, nothing else.
import { parseStudioFollowUp } from './intent.js';
import { ACTIVE_STATUSES, listStudioProjects } from './store.js';

export function isStudioStopCommand(tenantId: string, utterance: string): boolean {
  if (parseStudioFollowUp(utterance)?.kind !== 'stop') return false;
  return listStudioProjects(tenantId).some((p) => ACTIVE_STATUSES.has(p.status) || p.status === 'proposed');
}
