// "ghost, status" — what a studio project is doing, in a few spoken sentences. Read from the store only: no
// model, no network, well under a second.
import { basename } from 'node:path';
import type { StudioProject } from './store.js';

const secs = (ms: number) => (ms >= 90_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);
const list = (items: string[], max = 4) => (items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`);

export function speakStudioStatus(project: StudioProject, now = Date.now(), otherActive = 0): string {
  // A phase can end in its own full stop (an admission reason does): never say "clears..".
  const p = { ...project, phase: project.phase.replace(/[.\s]+$/, '') };
  const work = p.steps.filter((s) => s.kind === 'install' || s.kind === 'produce');
  const made = p.steps.flatMap((s) => s.outputs.filter((o) => o.ok).map((o) => basename(o.path)));
  const driven = p.tools.filter((t) => t.picked).map((t) => t.name);
  const parts: string[] = [];

  if (p.status === 'proposed') {
    parts.push(`${p.title}: waiting for your yes to start.`);
  } else if (p.status === 'done' || p.status === 'partial' || p.status === 'failed' || p.status === 'stopped') {
    const verb = p.status === 'done' ? 'is done' : p.status === 'partial' ? 'finished in part' : p.status === 'stopped' ? 'was stopped' : 'finished without files';
    parts.push(`${p.title} ${verb}${made.length ? `: made ${list(made)}` : ''}.`);
    const notMade = p.steps.filter((s) => s.kind === 'produce' && s.status !== 'done').map((s) => `${s.title.split(':')[0]} (${s.detail ?? s.status})`);
    if (notMade.length) parts.push(`Not made: ${list(notMade, 3)}.`);
    if (made.length) parts.push(`Files are in ${p.dir}/out.`);
  } else {
    // Several things can run at once (an app on the heavy slot, an approved install downloading): say each.
    const current = p.steps.find((s) => s.kind === 'produce' && s.status === 'running');
    const installing = p.steps.filter((s) => s.kind === 'install' && s.status === 'running');
    // The step in hand: the app running, else the next one not yet settled.
    const settled = (st: string) => st === 'done' || st === 'skipped' || st === 'failed';
    const inHand = current ?? work.find((s) => !settled(s.status) && s.status !== 'running') ?? installing[0];
    const index = inHand ? work.indexOf(inHand) + 1 : work.length;
    const where = work.length ? `step ${Math.max(1, index)} of ${work.length}` : 'planning';
    if (current?.startedAt) {
      const pace = current.pace && current.pace.duty < 1 ? `, paced to ${Math.round(current.pace.duty * 100)}% to keep the Mac smooth: ${current.pace.why}` : '';
      parts.push(`${p.title}, ${where}: ${current.title.replace(/^([^:]+):\s*/, '$1 is making ')} (${secs(now - Date.parse(current.startedAt))} in${pace}).`);
    } else {
      parts.push(`${p.title}, ${where}: ${p.phase}.`);
    }
    if (installing.length) parts.push(`${installing.map((s) => s.title.replace(/^Install /, 'Installing ')).join(', ')}.`);
    if (made.length) parts.push(`Made so far: ${list(made)}.`);
    const waiting = p.steps.find((s) => s.kind === 'install' && s.status === 'waiting');
    if (waiting && p.status !== 'waiting') parts.push(`${waiting.title} is waiting for your yes.`);
    if (p.tools.length) parts.push(`Found ${p.tools.length} tools; driving ${list(driven) || 'none yet'}.`);
  }
  const h = p.lastHost;
  if (h && (p.status === 'running' || p.status === 'cooling' || p.status === 'waiting')) {
    parts.push(`Mac: ${h.availableMb !== null ? `${(h.availableMb / 1024).toFixed(1)} GB free` : 'memory unread'}, ${h.thermal === 'hot' ? 'hot' : h.thermal === 'nominal' ? 'cool' : 'heat unread'}.`);
  }
  if (otherActive > 0) parts.push(`${otherActive} other background task${otherActive === 1 ? '' : 's'} running.`);
  return parts.join(' ');
}
