// KINGMAKER BY HANDS — Sol Ghost in the Kingmaker seat of the operator's CRM, driving it the way he would: in his own
// signed-in Chrome, by its own buttons (operator 2026-10-08: "i would like it to drive my crm the same way, email
// outreach etc, it gets plugged in as kingmaker into my crm for now to make me money asap … it should run my deal
// machines my content machine, my blog machine my bots making money all that").
//
// Same resolver, planner and executor as every app (ghost-hands-lane.ts): the CRM is a web app open in his Chrome (or
// opened in a new window when it is not) — no MCP token, no API. The machines are DATA (crm-machine-catalog.ts).
//
//   "run my deal machine"            read the tab (benign), then PROPOSE its internal run buttons; his yes presses them.
//   "what did the content machine make overnight"   the night's log for it + a fresh read of its tab (benign).
//   "run my CRM tonight"             PROPOSE the night: every internal run button, by machine, read back; his yes sets a
//                                    paced background job for the night (one timer, never a poll).
//   the night                        reads every machine, presses ONLY internal run buttons (each its own gated commit
//                                    under that yes; outbound words refused whatever a table says), then leaves a
//                                    MORNING BATCH: every outbound batch control with what it shows staged, and what was
//                                    held back and why (per-item sends, attestation, a label the hands can't press…).
//   "send all" / "send them"         one batch control at a time, read back with what it will send; one yes presses it
//                                    (a two-tap button's second tap is the same yes); then the next is offered.
//   "stop"                           cancels tonight's run, stops one in progress, or closes the batch. Nothing is sent.
// A signed-out CRM stops everything: Ghost never types a password and never acts on a sign-in page.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DeviceActionStep } from './device-action-governance.js';
import { CRM_MACHINES, OUTBOUND_WORDS, findCrmMachine, morningBatchControls, pressableRuns, type CrmControl, type CrmMachine } from './crm-machine-catalog.js';
import {
  armGhostHandsPlan, executeGhostHandsPlan, ghostHandsDeps, readPlace, sameDocumentChange, stripGhostLead,
  type GhostHandsDeps, type GhostHandsPlan, type GhostHandsRun, type GhostHandsTurn, type HandsPlace, type PlaceRead,
} from './ghost-hands-lane.js';
import { resolveWhereOpen } from './where-open.js';
import { roninCrmOrigin } from './ronin-crm-browser.js';
import { homeCrm, NO_CRM_OFFER } from './home-crm.js';
import { normalizeTenantId } from './tenant-context.js';
import { getDataRoot } from '../utils/runtime-paths.js';

// ── Parsing ──────────────────────────────────────────────────────────────────────────────────────────

export type KingmakerIntent =
  | { kind: 'run'; machine: CrmMachine }
  | { kind: 'read'; machine: CrmMachine; overnight: boolean }
  | { kind: 'night'; when: 'tonight' | 'now' }
  | { kind: 'batch' }
  | { kind: 'send' }
  | { kind: 'stop' }
  | { kind: 'report' };

const CRM_WORDS = '(?:my\\s+|the\\s+)?(?:crm|kingmaker|machines|money machines|whole\\s+crm|business|ronin(?:\\s+inc)?)';

/** Strict parse of the Kingmaker words. A machine must be one the catalog knows. Pure. */
export function parseKingmakerIntent(raw: string): KingmakerIntent | null {
  const t = stripGhostLead(raw).toLowerCase().replace(/[.!?]+$/, '').trim();
  if (!t) return null;
  if (new RegExp(`^(?:run|work|drive|operate|start)\\s+${CRM_WORDS}\\s+(?:tonight|overnight|all night|while i sleep)$`).test(t)
    || /^(?:run|work)\s+(?:everything|it all|all (?:of )?(?:my )?machines)\s+(?:tonight|overnight)$/.test(t)) return { kind: 'night', when: 'tonight' };
  if (new RegExp(`^(?:run|work|drive)\\s+${CRM_WORDS}\\s+(?:now|right now)$`).test(t)) return { kind: 'night', when: 'now' };
  if (/^(?:what(?:'s| is) in (?:the |my )?(?:morning )?batch|(?:show me |read me )?(?:the |my )?morning batch|what did you hold back|what(?:'s| is) staged|what(?:'s| is) waiting for me)$/.test(t)) return { kind: 'batch' };
  if (new RegExp(`^(?:how did (?:the|last) night go|what did ${CRM_WORDS} (?:do|make) (?:overnight|last night)|night report|kingmaker report)$`).test(t)) return { kind: 'report' };
  if (/^(?:(?:yes,?\s+)?send (?:them|them all|it all|all|everything|the batch)(?: now)?|approve (?:the|my) batch|send all|send the morning batch)$/.test(t)) return { kind: 'send' };
  if (/^(?:stop|stop it|stop the (?:run|night|batch|machines)|stop kingmaker|hold (?:everything|it all|them)|don'?t send(?: anything| them)?|cancel (?:tonight|the run|the night run))$/.test(t)) return { kind: 'stop' };
  const run = t.match(/^(?:run|start|fire up|kick off|crank|work)\s+(.+?)(?:\s+(?:now|for me|again))?$/);
  if (run) { const m = findCrmMachine(run[1]!); if (m) return { kind: 'run', machine: m }; }
  const read = t.match(/^(?:what did|what has|what's|how(?:'s| is| did)|check|read me|status of|how are)\s+(?:my\s+|the\s+)?(.+?)\s*(?:make|made|do|doing|done|produce|produced|going|look(?:ing)?)?(?:\s+(overnight|last night|today|so far))?$/);
  if (read) {
    const name = read[1]!.replace(/\s+(?:make|made|do|doing|done|produce|produced|going|looking|look)$/, '').trim();
    const m = findCrmMachine(name);
    if (m) return { kind: 'read', machine: m, overnight: /overnight|last night/.test(t) };
  }
  return null;
}

// ── State: tonight's schedule, the night's log, the morning batch ────────────────────────────────────

export interface NightPlanItem { machineId: string; labels: string[] }
export interface NightLogEntry { machineId: string; at: string; pressed: string[]; held: Array<{ label: string; why: string }>; status: string[]; error?: string }
export interface BatchEntry { machineId: string; machineName: string; label: string; does: string; arm2: boolean; staged: string[]; state: 'waiting' | 'pressed' | 'failed' | 'skipped'; detail?: string }
export interface HeldEntry { machineId: string; machineName: string; what: string; why: string }
export interface MorningBatch { id: string; tenantId: string; createdAt: string; entries: BatchEntry[]; held: HeldEntry[]; open: boolean; nightLog: NightLogEntry[]; summary: string }

interface Schedule { tenantId: string; conversationId: string; at: number; items: NightPlanItem[]; timer: NodeJS.Timeout | null; running: boolean; abort: AbortController; taskId: string | null }

const schedules = new Map<string, Schedule>();
const tkey = (tenantId: string) => normalizeTenantId(tenantId);

function batchFile(tenantId: string): string {
  const dir = join(getDataRoot(), 'kingmaker');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return join(dir, `${tkey(tenantId).replace(/[^a-z0-9_-]+/gi, '_')}-morning-batch.json`);
}
export function readMorningBatch(tenantId: string): MorningBatch | null {
  try { const f = batchFile(tenantId); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as MorningBatch : null; } catch { return null; }
}
function saveMorningBatch(b: MorningBatch): void {
  try { writeFileSync(batchFile(b.tenantId), JSON.stringify(b, null, 2), { mode: 0o600 }); } catch { /* the spoken report still says what happened */ }
}
export function kingmakerSchedule(tenantId: string): { at: number; running: boolean; items: NightPlanItem[] } | null {
  const s = schedules.get(tkey(tenantId));
  return s ? { at: s.at, running: s.running, items: s.items } : null;
}
export function __resetKingmakerForTests(): void {
  for (const s of schedules.values()) { if (s.timer) clearTimeout(s.timer); s.abort.abort(); }
  schedules.clear();
}

// ── Dependencies ─────────────────────────────────────────────────────────────────────────────────────

export interface KingmakerDeps {
  hands: GhostHandsDeps;
  /** Read a CRM tab (benign). Defaults to ghost-hands readPlace. */
  read: (place: Extract<HandsPlace, { kind: 'tab' | 'work' }>, sameDocUrl: string) => Promise<PlaceRead>;
  /** Press an armed/authorised plan (each click its own gated commit). Defaults to ghost-hands executeGhostHandsPlan. */
  execute: (plan: GhostHandsPlan) => Promise<GhostHandsRun>;
  /** The 8 GB host's paced background door (paced-heavy-job.ts runPacedHeavyJob). */
  paced: <T>(owner: string, job: (signal: AbortSignal | undefined) => Promise<T>, signal: AbortSignal) => Promise<{ ok: true; value: T } | { ok: false; reason: string }>;
  /** When the night starts (local hour, default 1 AM; SOLOMON_KINGMAKER_NIGHT_HOUR). */
  nightAt: (now: number) => number;
  /** One wait after the presses so the CRM's own jobs finish before the morning read (a single timer, never a poll). */
  settleAfterRunMs: number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  setTimer: (fn: () => void, ms: number) => NodeJS.Timeout;
  origin: () => string;
  now: () => number;
  task: { create: (tenantId: string, conversationId: string, title: string) => string | null; phase: (id: string, phase: string) => void; done: (id: string, spoken: string) => void; fail: (id: string, error: string) => void };
}

function nextNight(now: number, env: NodeJS.ProcessEnv = process.env): number {
  const hour = Math.min(23, Math.max(0, Number(env.SOLOMON_KINGMAKER_NIGHT_HOUR ?? 1) || 1));
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= now + 60_000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

const defaultDeps = (): KingmakerDeps => ({
  hands: ghostHandsDeps(),
  read: (place, sameDocUrl) => readPlace(place, { sameDocUrl }),
  execute: (plan) => executeGhostHandsPlan(plan),
  paced: async (owner, job, signal) => {
    const { runPacedHeavyJob } = await import('./paced-heavy-job.js');
    // Not preemptible: a voice turn waits its turn behind one press; it never cancels the whole night.
    const run = await runPacedHeavyJob({ kind: 'browser', lane: 'background', owner, estimatedMb: 350, takeBrowserLock: false, signal }, () => job(signal));
    return run.ok ? { ok: true, value: run.value } : { ok: false, reason: run.refusal.reason };
  },
  nightAt: (now) => nextNight(now),
  settleAfterRunMs: Number(process.env.SOLOMON_KINGMAKER_SETTLE_MS ?? 90_000) || 90_000,
  sleep: (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  }),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  origin: () => roninCrmOrigin(),
  now: () => Date.now(),
  task: {
    create: (tenantId, conversationId, title) => { try { return taskApi?.create(tenantId, conversationId, title) ?? null; } catch { return null; } },
    phase: (id, phase) => { try { taskApi?.phase(id, phase); } catch { /* status only */ } },
    done: (id, spoken) => { try { taskApi?.done(id, spoken); } catch { /* status only */ } },
    fail: (id, error) => { try { taskApi?.fail(id, error); } catch { /* status only */ } },
  },
});

/** The background task registry, loaded once (the board and "how's the night going" read it). */
let taskApi: KingmakerDeps['task'] | null = null;
void import('./background-task-registry.js').then((reg) => {
  taskApi = {
    create: (tenantId, conversationId, title) => reg.createBackgroundTask({ tenantId, conversationId, kind: 'kingmaker', route: 'kingmaker', transcript: title, title }).id,
    phase: (id, phase) => { reg.setBackgroundTaskPhase(id, phase); },
    done: (id, spoken) => { reg.completeBackgroundTask(id, { spoken, spokenKind: 'engine-report', executed: true, artifactId: null, awaitingSlotId: null, awaitingConfirmation: false }); },
    fail: (id, error) => { reg.failBackgroundTask(id, error); },
  };
}).catch(() => undefined);

let override: Partial<KingmakerDeps> | null = null;
export function kingmakerDeps(): KingmakerDeps { return { ...defaultDeps(), ...(override ?? {}) }; }
export function __setKingmakerForTests(deps: Partial<KingmakerDeps> | null): void { override = deps; }

// ── Reading the CRM ──────────────────────────────────────────────────────────────────────────────────

const fold = (s: unknown): string => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** The CRM's own sign-in screen (admin.js #login-view), or a sign-in URL. */
export function crmSignedOut(lines: string[], url = ''): boolean {
  if (/\/(?:login|signin|sign-in)\b/i.test(url)) return true;
  const text = lines.map(fold);
  const signIn = text.some((l) => /^sign in\b/.test(l) || /^create the admin account/.test(l));
  return signIn && text.some((l) => /admin access|create the admin account|authenticator code|password/.test(l));
}

/** "Queued 12", "Sent today 30 / 100" … the machine's status words with the value next to them. Pure. */
export function machineStatus(m: CrmMachine, lines: string[]): string[] {
  const out: string[] = [];
  for (const word of m.status) {
    const i = lines.findIndex((l) => fold(l).includes(fold(word)));
    if (i < 0) continue;
    const here = lines[i]!.trim();
    const next = (lines[i + 1] ?? '').trim();
    const fact = /\d/.test(here) || !next || next.length > 18 || !/\d|on|off|open|closed|running|draft/i.test(next) ? here : `${here} ${next}`;
    if (!out.includes(fact)) out.push(fact);
    if (out.length >= 6) break;
  }
  return out;
}

/** Where the CRM is, as a place to read/act and the exact admin URL the tab must show. */
async function crmPlace(m: CrmMachine, k: KingmakerDeps): Promise<{ place: Extract<HandsPlace, { kind: 'tab' | 'work' }>; target: string } | { error: string }> {
  const origin = k.origin();
  const target = `${origin}/admin/#${m.tab}`;
  const where = await resolveWhereOpen('crm', { webOnly: true }, k.hands.where);
  if (where.kind === 'no-chrome') return { error: where.reason };
  if (where.kind === 'tab' && (where.tab.url === target || sameDocumentChange(where.tab.url, target))) {
    return { place: { kind: 'tab', pid: where.pid, windowId: where.tab.windowId, tabId: where.tab.tabId, url: where.tab.url, title: where.tab.title }, target };
  }
  // Not open (or on another page of the site): a NEW window on a real admin tab, then the hash hop; closed after.
  return { place: { kind: 'work', url: `${origin}/admin/#${m.viaTab ?? m.tab}` }, target };
}

async function readMachine(m: CrmMachine, k: KingmakerDeps): Promise<{ lines: string[]; status: string[]; place: Extract<HandsPlace, { kind: 'tab' | 'work' }>; target: string } | { error: string; signedOut?: boolean }> {
  const where = await crmPlace(m, k);
  if ('error' in where) return where;
  let seen: PlaceRead;
  try { seen = await k.read(where.place, where.target); } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  const lines = seen.lines.map((l) => l.text.trim()).filter(Boolean);
  if (crmSignedOut(lines, seen.url)) return { error: 'Your CRM is asking you to sign in. Sign in to ronininc.org in Chrome yourself (I never type passwords), then ask again. Nothing was done.', signedOut: true };
  try { if (new URL(seen.url).host !== new URL(where.target).host) return { error: `Chrome ended on ${new URL(seen.url).host}, not your CRM: it looks like you need to sign in. Nothing was done.`, signedOut: true }; } catch { /* keep */ }
  return { lines, status: machineStatus(m, lines), place: where.place, target: where.target };
}

// ── Plans ────────────────────────────────────────────────────────────────────────────────────────────

const visible = (lines: string[], label: string): boolean => label.split('|').some((alt) => {
  const want = fold(alt.replace(/\*$/, ''));
  return lines.some((l) => (alt.endsWith('*') ? fold(l).startsWith(want) : fold(l).includes(want)));
});

/** The governed steps for pressing `controls` on a machine's tab, and which control each click belongs to. Pure. */
export function pressSteps(m: CrmMachine, controls: CrmControl[], lines: string[]): { steps: DeviceActionStep[]; owners: Array<string | null> } {
  const steps: DeviceActionStep[] = [
    { kind: 'navigate', describe: 'find your CRM window', target: 'Google Chrome' },
    { kind: 'read', describe: `read your CRM's ${m.name} tab` },
  ];
  const owners: Array<string | null> = [];
  // A view switch only when the controls are not showing yet.
  if (m.prep && controls.some((c) => !visible(lines, c.label))) {
    for (const p of m.prep) { steps.push({ kind: 'click', target: p.label, describe: `switch to "${p.label}"` }); owners.push(null); }
  }
  for (const c of controls) {
    steps.push({ kind: 'click', target: c.label, describe: `press "${c.label.replace(/\*$/, '…')}" on ${m.name}` });
    owners.push(c.label);
    if (c.arm2) {
      steps.push({ kind: 'click', target: 'Tap again*|TAP AGAIN*', describe: `tap "${c.label.replace(/\*$/, '…')}" again to confirm (the CRM's own two-tap)` });
      owners.push(c.label);
    }
  }
  return { steps, owners };
}

/** The controls fully pressed when `landed` clicks of a press flow landed (a two-tap counts only when both did). */
export function controlsPressed(owners: Array<string | null>, landed: number): string[] {
  const out: string[] = [];
  const seen = new Map<string, number>();
  const total = new Map<string, number>();
  for (const o of owners) if (o) total.set(o, (total.get(o) ?? 0) + 1);
  owners.slice(0, Math.max(0, landed)).forEach((o) => {
    if (!o) return;
    seen.set(o, (seen.get(o) ?? 0) + 1);
    if (seen.get(o) === total.get(o)) out.push(o);
  });
  return out;
}

function crmPlan(m: CrmMachine, place: HandsPlace, target: string, steps: DeviceActionStep[], origin: GhostHandsPlan['origin'], readBack: string, doneLine: string, meta: Record<string, unknown>): GhostHandsPlan {
  return {
    id: `km_${randomBytes(6).toString('hex')}`, serviceId: 'ronin-crm', serviceName: 'your CRM', place, sameDocUrl: target,
    action: { surface: 'mac_app', appTarget: 'Google Chrome', intent: readBack.slice(0, 400), steps }, readBack, doneLine, origin, meta,
  };
}

/** The internal presses a machine gets right now, and what is held (with why), from a fresh read. Pure. */
export function internalPresses(m: CrmMachine, lines: string[]): { press: CrmControl[]; held: Array<{ label: string; why: string }> } {
  const press: CrmControl[] = [];
  const held: Array<{ label: string; why: string }> = [];
  const text = lines.join('\n');
  for (const c of m.run) {
    if (c.handsBlocked) { held.push({ label: c.label, why: c.handsBlocked }); continue; }
    if (c.attest || c.arm2) { held.push({ label: c.label, why: c.attest ? 'it needs your attestation tick' : 'it takes a two-tap confirm' }); continue; }
    if (OUTBOUND_WORDS.test(c.label)) { held.push({ label: c.label, why: 'its words say it sends or publishes' }); continue; }
    if (c.skipIf && c.skipIf.status.test(text)) { held.push({ label: c.label, why: c.skipIf.why }); continue; }
    press.push(c);
  }
  return { press, held };
}

const say = (labels: string[]): string => (labels.length <= 1 ? (labels[0] ? `"${labels[0]}"` : '') : `${labels.slice(0, -1).map((l) => `"${l}"`).join(', ')} and "${labels[labels.length - 1]}"`);

const kturn = (disposition: GhostHandsTurn['disposition'], spoken: string, output: Record<string, unknown> = {}, extra: Partial<GhostHandsTurn> = {}): GhostHandsTurn =>
  ({ spoken, disposition, confirmationRequired: false, executed: false, output: { lane: 'kingmaker', ...output }, ...extra });

async function planRun(tenantId: string, conversationId: string, m: CrmMachine, k: KingmakerDeps): Promise<GhostHandsTurn> {
  if (m.readOnly && !m.run.length) {
    const r = await readMachine(m, k);
    if ('error' in r) return kturn('FAILED', r.error);
    return kturn('READ', `${m.name} has nothing for me to run: ${m.readOnly}. Right now it shows ${r.status.join('; ') || 'no status I can read'}.`, { machine: m.id, status: r.status });
  }
  const r = await readMachine(m, k);
  if ('error' in r) return kturn('FAILED', r.error, { machine: m.id });
  const { press, held } = internalPresses(m, r.lines);
  const missing = press.filter((c) => !visible(r.lines, c.label) && !(m.prep?.length));
  const ready = press.filter((c) => !missing.includes(c));
  const heldAll = [...held, ...missing.map((c) => ({ label: c.label, why: 'it is not showing on the tab right now' }))];
  if (!ready.length) return kturn('FAILED', `I won't press anything on ${m.name}: ${heldAll.map((h) => `"${h.label}" — ${h.why}`).join('; ') || 'it has no internal run buttons'}. Nothing was done.`, { machine: m.id, held: heldAll });
  const labels = ready.map((c) => c.label);
  const readBack = `press ${say(labels)} on your CRM's ${m.name} tab — internal work only (${ready.map((c) => c.does).join('; ')}); nothing goes out${heldAll.length ? `. I'm leaving ${say(heldAll.map((h) => h.label))} alone (${heldAll.map((h) => h.why).join('; ')})` : ''}`;
  const plan = crmPlan(m, r.place, r.target, pressSteps(m, ready, r.lines).steps, 'crm-run', readBack, `I pressed ${say(labels)} on ${m.name}.`, { machine: m.id, tenantId, conversationId });
  const spoken = armGhostHandsPlan(tenantId, conversationId, plan, k.now());
  return kturn('PROPOSED', `${m.name} shows ${r.status.join('; ') || 'no status I can read'}. ${spoken}`, { machine: m.id, status: r.status, press: labels, held: heldAll }, { confirmationRequired: true });
}

async function planRead(m: CrmMachine, overnight: boolean, tenantId: string, k: KingmakerDeps): Promise<GhostHandsTurn> {
  const batch = readMorningBatch(tenantId);
  const log = batch?.nightLog.find((e) => e.machineId === m.id) ?? null;
  const r = await readMachine(m, k);
  const now = 'error' in r ? `I couldn't read it just now: ${r.error}` : `Right now ${m.name} shows ${r.status.join('; ') || 'no status I can read'}`;
  const night = log
    ? (log.pressed.length ? `Overnight I pressed ${say(log.pressed)} on it${log.held.length ? ` and left ${say(log.held.map((h) => h.label))} alone` : ''}.` : `Overnight I didn't press anything on it${log.held.length ? ` (${log.held.map((h) => h.why).join('; ')})` : ''}.`)
    : overnight ? "I didn't run it overnight." : '';
  const staged = batch?.open ? batch.entries.filter((e) => e.machineId === m.id && e.state === 'waiting') : [];
  const wait = staged.length ? ` Waiting for your yes: ${staged.map((e) => `"${e.label.replace(/\*$/, '…')}"${e.staged.length ? ` (${e.staged.join(', ')})` : ''}`).join('; ')}.` : '';
  return kturn('READ', `${night} ${now}.${wait}`.trim(), { machine: m.id, status: 'error' in r ? [] : r.status });
}

function planNight(tenantId: string, conversationId: string, when: 'tonight' | 'now', k: KingmakerDeps): GhostHandsTurn {
  const items: NightPlanItem[] = [];
  for (const m of CRM_MACHINES) {
    const runs = pressableRuns(m).filter((c) => !OUTBOUND_WORDS.test(c.label));
    if (runs.length) items.push({ machineId: m.id, labels: runs.map((c) => c.label) });
  }
  const at = when === 'now' ? k.now() : k.nightAt(k.now());
  const atSpoken = when === 'now' ? 'right now' : `tonight at ${new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  const list = items.map((it) => {
    const m = CRM_MACHINES.find((x) => x.id === it.machineId)!;
    const prep = m.prep?.length ? `${m.prep.map((p) => p.label).join(', ')} (only to show the buttons), ` : '';
    return `${m.name}: ${prep}${it.labels.join(', ')}`;
  }).join('; ');
  const readBack = `run your CRM ${atSpoken} by hand in your Chrome, pressing only internal buttons — ${list}. A button whose words say it sends, or one a machine's status makes outbound, is held. Nothing goes out: every send, post and publish waits for your yes in a morning batch`;
  const plan: GhostHandsPlan = {
    id: `night_${randomBytes(6).toString('hex')}`, serviceId: 'ronin-crm', serviceName: 'your CRM', place: { kind: 'work', url: `${k.origin()}/admin/#brief` }, sameDocUrl: null,
    action: { surface: 'mac_app', appTarget: 'Google Chrome', intent: 'Kingmaker night run', steps: [{ kind: 'read', describe: 'read every machine' }] },
    readBack, doneLine: '', origin: 'crm-night', meta: { tenantId, conversationId, at, items },
  };
  const spoken = armGhostHandsPlan(tenantId, conversationId, plan, k.now());
  return kturn('PROPOSED', spoken, { at, items }, { confirmationRequired: true });
}

function batchSummary(b: MorningBatch): string {
  const waiting = b.entries.filter((e) => e.state === 'waiting');
  const ready = waiting.length ? `Ready for your yes: ${waiting.map((e) => `${e.machineName} "${e.label.replace(/\*$/, '…')}"${e.staged.length ? ` (${e.staged.join(', ')})` : ''}`).join('; ')}.` : 'Nothing is waiting to send.';
  const held = b.held.length ? ` Held back: ${b.held.slice(0, 8).map((h) => `${h.machineName} ${h.what} — ${h.why}`).join('; ')}.` : '';
  return `${ready}${held}`;
}

async function proposeNextSend(tenantId: string, conversationId: string, b: MorningBatch, k: KingmakerDeps): Promise<GhostHandsTurn> {
  const next = b.entries.findIndex((e) => e.state === 'waiting');
  if (next < 0) {
    b.open = false; saveMorningBatch(b);
    return kturn('DONE', `That's the whole morning batch.${b.held.length ? ` Still yours to do by hand: ${b.held.slice(0, 6).map((h) => `${h.machineName} ${h.what}`).join('; ')}.` : ''}`, { batch: b.id });
  }
  const e = b.entries[next]!;
  const m = CRM_MACHINES.find((x) => x.id === e.machineId)!;
  const control = m.gated.find((c) => c.label === e.label)!;
  const r = await readMachine(m, k);
  if ('error' in r) return kturn('FAILED', r.error, { batch: b.id, machine: m.id });
  if (!visible(r.lines, control.label) && !m.prep?.length) {
    e.state = 'skipped'; e.detail = 'not showing on the tab'; saveMorningBatch(b);
    return kturn('READ', `${m.name}'s "${control.label.replace(/\*$/, '…')}" isn't showing on its tab any more, so there's nothing to send there. Say send all for the next one.`, { batch: b.id });
  }
  const shows = r.status.length ? ` It shows ${r.status.join('; ')}.` : '';
  const readBack = `press "${control.label.replace(/\*$/, '…')}" on your CRM's ${m.name} tab${control.arm2 ? ' (and its tap-again confirm)' : ''} — that ${control.does}.${shows} This one goes out`;
  const plan = crmPlan(m, r.place, r.target, pressSteps(m, [control], r.lines).steps, 'crm-batch', readBack, `${m.name}: I pressed "${control.label.replace(/\*$/, '…')}".`, { tenantId, conversationId, batchId: b.id, index: next });
  const spoken = armGhostHandsPlan(tenantId, conversationId, plan, k.now());
  return kturn('PROPOSED', spoken, { batch: b.id, index: next, machine: m.id }, { confirmationRequired: true });
}

function stop(tenantId: string, k: KingmakerDeps): GhostHandsTurn | null {
  const s = schedules.get(tkey(tenantId));
  const b = readMorningBatch(tenantId);
  if (s) {
    if (s.timer) clearTimeout(s.timer);
    s.abort.abort();
    schedules.delete(tkey(tenantId));
    if (s.taskId) k.task.fail(s.taskId, "stopped by the owner");
    return kturn('DONE', s.running ? 'Stopping the CRM run now. Nothing goes out; what I already pressed was internal work only.' : 'Tonight\'s CRM run is cancelled. Nothing was pressed.', { stopped: s.running ? 'running' : 'scheduled' });
  }
  if (b?.open) {
    b.open = false; saveMorningBatch(b);
    const left = b.entries.filter((e) => e.state === 'waiting').length;
    return kturn('DONE', `Stopped. I won't press anything else in the morning batch${left ? `; ${left} batch control${left === 1 ? ' is' : 's are'} left unpressed for you` : ''}.`, { batch: b.id });
  }
  return null;
}


/**
 * A Kingmaker turn, or null when the words are not this lane's (or nothing is open for "send all"/"stop" to act on,
 * so those words stay with the lanes that own them). Reads are benign; every press is PROPOSED here.
 */
export async function planKingmakerTurn(input: { tenantId: string; conversationId: string; userText: string }, deps: Partial<KingmakerDeps> = {}): Promise<GhostHandsTurn | null> {
  const k = { ...kingmakerDeps(), ...deps };
  if (!k.hands.enabled()) return null;
  const intent = parseKingmakerIntent(input.userText);
  if (!intent) return null;
  // No CRM on this device: there is no catalog to run. Say so and offer to connect one.
  if (homeCrm().none) return kturn('READ', NO_CRM_OFFER);
  const batch = readMorningBatch(input.tenantId);
  if (intent.kind === "stop") return stop(input.tenantId, k);
  if (intent.kind === 'send') {
    if (!batch?.open) return null;
    return proposeNextSend(input.tenantId, input.conversationId, batch, k);
  }
  if (intent.kind === 'batch' || intent.kind === 'report') {
    const s = schedules.get(tkey(input.tenantId));
    if (s && !batch) return kturn('READ', s.running ? 'The CRM run is going now; the morning batch comes when it finishes.' : `Your CRM run is set for ${new Date(s.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}. No batch yet.`);
    if (!batch) return kturn('READ', "There's no morning batch yet. Say \"run my CRM tonight\" and I'll leave one.");
    return kturn('READ', `${batch.summary} ${batchSummary(batch)}`.trim(), { batch: batch.id });
  }
  // The machine catalog is the Ronin Inc admin's buttons. On a device whose home CRM is another CRM, never press
  // Ronin buttons there: step aside so "open my CRM" opens the home CRM and its own MCP answers.
  if (!homeCrm().isRonin) return null;
  if (!k.hands.macControl() || !k.hands.handsConfigured()) {
    return kturn('DISABLED', !k.hands.macControl() ? "Mac control is switched off, so I won't touch your CRM. Nothing was done." : "Hands of Horus isn't set up, so I can't drive your CRM. Nothing was done.");
  }
  try {
    if (intent.kind === 'run') return await planRun(input.tenantId, input.conversationId, intent.machine, k);
    if (intent.kind === 'read') return await planRead(intent.machine, intent.overnight, input.tenantId, k);
    return planNight(input.tenantId, input.conversationId, intent.when, k);
  } catch (error) {
    return kturn('FAILED', `That didn't work: ${error instanceof Error ? error.message : String(error)}. Nothing was done.`);
  }
}

// ── After his yes ────────────────────────────────────────────────────────────────────────────────────

/** Run a Kingmaker plan once, after the operator's yes; a batch send offers the next one in the same reply. */
export async function executeKingmakerPlan(plan: GhostHandsPlan, deps: Partial<KingmakerDeps> = {}): Promise<GhostHandsRun> {
  const k = { ...kingmakerDeps(), ...deps };
  const meta = (plan.meta ?? {}) as { tenantId?: string; conversationId?: string; at?: number; items?: NightPlanItem[]; batchId?: string; index?: number };
  if (plan.origin === 'crm-night') {
    const tenantId = String(meta.tenantId ?? 'primary');
    scheduleNight(tenantId, String(meta.conversationId ?? ''), Number(meta.at ?? k.now()), meta.items ?? [], k);
    const when = Number(meta.at) <= k.now() + 1000 ? 'now' : `at ${new Date(Number(meta.at)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    return { ok: true, spoken: `Set. I'll run your CRM ${when} and leave the morning batch for you. Say stop to cancel it.`, phase: 'SCHEDULED', commitsLanded: 0, detail: 'scheduled' };
  }
  const run = await k.execute(plan);
  if (plan.origin !== 'crm-batch') return run;
  const tenantId = String(meta.tenantId ?? 'primary');
  const b = readMorningBatch(tenantId);
  if (!b || b.id !== meta.batchId || typeof meta.index !== 'number' || !b.entries[meta.index]) return run;
  b.entries[meta.index]!.state = run.ok ? 'pressed' : 'failed';
  b.entries[meta.index]!.detail = run.detail.slice(0, 200);
  saveMorningBatch(b);
  if (!run.ok) return run;
  const next = await proposeNextSend(tenantId, String(meta.conversationId ?? ''), b, k).catch(() => null);
  return next ? { ...run, spoken: `${run.spoken} ${next.confirmationRequired ? `Next: ${next.spoken}` : next.spoken}` } : run;
}

// ── The night ────────────────────────────────────────────────────────────────────────────────────────

function scheduleNight(tenantId: string, conversationId: string, at: number, items: NightPlanItem[], k: KingmakerDeps): void {
  const prior = schedules.get(tkey(tenantId));
  if (prior?.timer) clearTimeout(prior.timer);
  prior?.abort.abort();
  const s: Schedule = { tenantId, conversationId, at, items, timer: null, running: false, abort: new AbortController(), taskId: null };
  s.taskId = k.task.create(tenantId, conversationId, 'Kingmaker night run');
  if (s.taskId) k.task.phase(s.taskId, `set for ${new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`);
  schedules.set(tkey(tenantId), s);
  // One timer to the start time: the run is an event, never a poll.
  s.timer = k.setTimer(() => { void runNight(s, k); }, Math.max(0, at - k.now()));
}

/** The night itself (exported for the hermetic suite). Never throws. */
export async function runNight(s: { tenantId: string; conversationId: string; items: NightPlanItem[]; abort: AbortController; running?: boolean; taskId?: string | null }, k: KingmakerDeps = kingmakerDeps()): Promise<MorningBatch | null> {
  s.running = true;
  if (s.taskId) k.task.phase(s.taskId, 'running');
  const result = await k.paced('kingmaker-night', async (preempt) => {
    const log: NightLogEntry[] = [];
    const signal = s.abort.signal;
    let signedOut: string | null = null;
    for (const item of s.items) {
      if (signal.aborted || preempt?.aborted) break;
      const m = CRM_MACHINES.find((x) => x.id === item.machineId);
      if (!m) continue;
      const entry: NightLogEntry = { machineId: m.id, at: new Date(k.now()).toISOString(), pressed: [], held: [], status: [] };
      log.push(entry);
      const r = await readMachine(m, k);
      if ('error' in r) { entry.error = r.error; if (r.signedOut) { signedOut = r.error; break; } continue; }
      entry.status = r.status;
      const { press, held } = internalPresses(m, r.lines);
      // Only what he said yes to (the night's list), and only what is showing.
      const approved = press.filter((c) => item.labels.includes(c.label) && (visible(r.lines, c.label) || !!m.prep?.length));
      entry.held = [...held, ...press.filter((c) => !approved.includes(c)).map((c) => ({ label: c.label, why: item.labels.includes(c.label) ? 'it was not showing on the tab' : 'it was not in tonight\'s list' }))];
      if (!approved.length) continue;
      const flow = pressSteps(m, approved, r.lines);
      const plan = crmPlan(m, r.place, r.target, flow.steps, 'crm-run', `night run: ${approved.map((c) => c.label).join(', ')}`, '', { machine: m.id, night: true });
      // Belt and braces: whatever a table says, a press whose words say it sends is never part of the night.
      if (plan.action.steps.some((st) => st.kind === 'click' && OUTBOUND_WORDS.test(String(st.target ?? '')))) { entry.error = 'a press looked outbound; nothing was pressed'; continue; }
      const run = await k.execute(plan);
      entry.pressed = run.ok ? approved.map((c) => c.label) : controlsPressed(flow.owners, run.commitsLanded);
      if (!run.ok) entry.error = run.detail.slice(0, 200);
    }
    if (!signedOut && !signal.aborted) await k.sleep(k.settleAfterRunMs, signal);
    // The morning read: what each machine shows staged, and what waits for him.
    const entries: BatchEntry[] = [];
    const heldOut: HeldEntry[] = [];
    if (!signedOut && !signal.aborted) {
      for (const m of CRM_MACHINES) {
        if (signal.aborted) break;
        if (!m.gated.length && !log.some((e) => e.machineId === m.id && e.held.length)) continue;
        const batchControls = morningBatchControls(m);
        let status: string[] = [];
        let lines: string[] = [];
        if (batchControls.length) {
          const r = await readMachine(m, k);
          if ('error' in r) { heldOut.push({ machineId: m.id, machineName: m.name, what: 'its tab', why: r.error }); if (r.signedOut) break; continue; }
          status = r.status; lines = r.lines;
        }
        for (const c of batchControls) {
          if (!visible(lines, c.label) && !m.prep?.length) continue;
          entries.push({ machineId: m.id, machineName: m.name, label: c.label, does: c.does, arm2: !!c.arm2, staged: status, state: 'waiting' });
        }
        for (const c of m.gated.filter((g) => !batchControls.includes(g))) {
          heldOut.push({ machineId: m.id, machineName: m.name, what: `"${c.label.replace(/\*$/, '…')}"`, why: c.attest ? 'it needs your attestation tick' : c.handsBlocked ? `I can't press it by hand: ${c.handsBlocked}` : c.perItem ? 'it goes one item at a time, so it is yours to review' : 'it is not a batch control' });
        }
        const nightHeld = log.find((e) => e.machineId === m.id)?.held ?? [];
        for (const h of nightHeld) heldOut.push({ machineId: m.id, machineName: m.name, what: `"${h.label}"`, why: h.why });
        // Internal work the hands could not press at all (not in tonight's list) is said too, with why.
        for (const c of m.run.filter((r) => r.handsBlocked && !nightHeld.some((h) => h.label === r.label))) {
          heldOut.push({ machineId: m.id, machineName: m.name, what: `"${c.label}"`, why: `I can't press it by hand: ${c.handsBlocked}` });
        }
      }
    }
    const pressed = log.reduce((n, e) => n + e.pressed.length, 0);
    const summary = signedOut ? `The CRM run stopped: ${signedOut}`
      : signal.aborted ? `The CRM run was stopped after ${pressed} internal press${pressed === 1 ? '' : 'es'}.`
        : `Overnight I pressed ${pressed} internal button${pressed === 1 ? '' : 's'} across ${log.filter((e) => e.pressed.length).length} machine${log.filter((e) => e.pressed.length).length === 1 ? '' : 's'}; nothing went out.`;
    const batch: MorningBatch = { id: `mb_${randomBytes(6).toString('hex')}`, tenantId: s.tenantId, createdAt: new Date(k.now()).toISOString(), entries, held: heldOut, open: !signedOut && entries.length > 0, nightLog: log, summary };
    saveMorningBatch(batch);
    return batch;
  }, s.abort.signal).catch((error) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }));
  s.running = false;
  schedules.delete(tkey(s.tenantId));
  if (!result.ok) { if (s.taskId) k.task.fail(s.taskId, result.reason); return null; }
  if (s.taskId) k.task.done(s.taskId, `${result.value.summary} ${batchSummary(result.value)}`.trim());
  return result.value;
}
