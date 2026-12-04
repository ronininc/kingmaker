// LAN PLACEMENT POLICY — which machine and which model serve one task. Pure: no I/O, no clock, no env.
//
// The owner's policy, as code:
//   • voice, classification, governance decisions, trivial tasks → THIS MAC (the edge), small model, always.
//     The edge never runs a model above EDGE_MODEL_MAX_GB, whatever is installed;
//   • deep reasoning, research passes, batch jobs → a VERIFIED big host on the local network, on the best
//     model it offers that fits its memory;
//   • no big host reachable → a REFUSAL carrying one plain operator line. The router never runs a big task
//     on the small model and hands back a weak answer as if nothing happened;
//   • Mac under memory pressure → batch is shed first (PRESSURE_SHED_ORDER). Voice is never shed here.
// Every result names the host, the model and the reason, so the audit trail records placement and not just
// outcome (lan-model-router.ts writes it).

import { DEFAULT_PINNED_FAST_MODEL, pickBestGeneralModel, pickFastClassifierModel } from '../ollama-local-provider.js';
import { modelFootprintGb } from '../host-capacity.js';
import type { LanHostKind, LanHostRole, LanHostStatus } from './lan-hosts.js';

export const PLACEMENT_TASK_KINDS = ['voice', 'classification', 'governance', 'decision', 'trivial', 'deep-reasoning', 'research', 'batch'] as const;
export type PlacementTaskKind = typeof PLACEMENT_TASK_KINDS[number];
/** 'decision': a typed decision (runtime/decide): served by decide(), logprob-scored on the edge, never generated. */
export type EdgeTaskKind = 'voice' | 'classification' | 'governance' | 'decision' | 'trivial';
export type BigTaskKind = 'deep-reasoning' | 'research' | 'batch';

const EDGE_KINDS: ReadonlySet<string> = new Set<EdgeTaskKind>(['voice', 'classification', 'governance', 'decision', 'trivial']);
const BIG_KINDS: ReadonlySet<string> = new Set<BigTaskKind>(['deep-reasoning', 'research', 'batch']);
export const isEdgeTaskKind = (kind: unknown): kind is EdgeTaskKind => EDGE_KINDS.has(String(kind));
export const isBigTaskKind = (kind: unknown): kind is BigTaskKind => BIG_KINDS.has(String(kind));
export const isPlacementTaskKind = (kind: unknown): kind is PlacementTaskKind => EDGE_KINDS.has(String(kind)) || BIG_KINDS.has(String(kind));

/** What goes first when the Mac is short on memory. Voice is never on this list. */
export const PRESSURE_SHED_ORDER: readonly BigTaskKind[] = ['batch'];

/** The largest model footprint (GB, weights + runtime) the edge Mac ever runs. */
export const EDGE_MODEL_MAX_GB = 4;
// The shared fit math takes a "host memory" and reserves 4 GB for the OS (hostModelBudgetGb), so an 8 GB
// host-equivalent is exactly a 4 GB model budget, and it keeps pickBestGeneralModel on its small-first ranking.
const EDGE_FIT_HOST_EQUIVALENT_GB = EDGE_MODEL_MAX_GB + 4;

export const DEFAULT_EDGE_OFFER = 'do a short first pass on the small model, marked as limited, if you want it';

const EDGE_REASON: Record<EdgeTaskKind, string> = {
  voice: 'voice runs on this Mac, small model, always',
  classification: 'classification runs on this Mac, small model, always',
  governance: 'governance decisions run on this Mac, small model, always',
  decision: 'typed decisions run on this Mac, scored not generated (decide())',
  trivial: 'a trivial task stays on this Mac',
};
const TASK_NOUN: Record<BigTaskKind, string> = { 'deep-reasoning': 'deep task', research: 'research pass', batch: 'batch job' };

export interface PlacementHost { id: string; label: string; role: LanHostRole; kind: LanHostKind; baseUrl: string }

export interface PlacementInput {
  kind: PlacementTaskKind;
  /** Registry + last probe, edge included (lan-hosts.ts currentLanHostStatuses). */
  hosts: LanHostStatus[];
  /** The Mac is under memory pressure right now (memory-pressure-guardrail's heavy-job deferral). */
  memoryPressure?: boolean;
  /** A model the task asks for on the big host; used only when that host offers it. */
  preferredModel?: string;
  /** What the operator line offers to do on the Mac instead ("on this Mac I can …"). */
  edgeOffer?: string;
}

export interface Placement {
  /** place: run it on `host` with `model`. refuse: no host can take it. shed: dropped to protect the Mac. */
  decision: 'place' | 'refuse' | 'shed';
  kind: PlacementTaskKind;
  host: PlacementHost | null;
  model: string | null;
  reason: string;
  /** The one plain line for the operator when the task does not run. Null when it is placed. */
  operatorLine: string | null;
}

const hostOf = (h: LanHostStatus): PlacementHost => ({ id: h.id, label: h.label, role: h.role, kind: h.kind, baseUrl: h.baseUrl });

function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** GB as sold (binary) → the decimal GB the shared fit math is written in (an 8 GB Mac reports 8.59). */
const soldGbToDecimal = (gb: number): number => (gb * 1024 ** 3) / 1e9;

/** The model the edge runs for this kind: the fastest classifier, or the small-first general pick, never above the cap. */
export function pickEdgeModel(kind: EdgeTaskKind, models: string[], sizes: Record<string, number> = {}): { model: string; why: string } {
  const fits = (models ?? []).filter((m) => m && modelFootprintGb(m, sizes[m]) <= EDGE_MODEL_MAX_GB);
  // A typed decision needs the 1.7b: the 0.6b scored near chance in the 2026-10-10 decide() benchmark.
  const decider = kind === 'decision' ? fits.find((m) => /qwen3[^:]*:1\.7b/i.test(m)) : undefined;
  const picked = decider ?? (kind === 'trivial'
    ? pickBestGeneralModel(fits, { hostMemoryGb: EDGE_FIT_HOST_EQUIVALENT_GB, sizes })
    : pickFastClassifierModel(fits));
  if (picked) return { model: picked, why: `${picked} (installed here, within the ${EDGE_MODEL_MAX_GB} GB edge cap)` };
  return { model: DEFAULT_PINNED_FAST_MODEL, why: `${DEFAULT_PINNED_FAST_MODEL}, the pinned fast model (no installed list read yet)` };
}

/** The model a big host serves deep work on: the operator's pin, the task's ask, or the largest that fits. */
export function pickBigHostModel(host: LanHostStatus, preferred?: string): { model: string | null; why: string } {
  const offered = host.models ?? [];
  if (host.pinnedModel) {
    return offered.includes(host.pinnedModel)
      ? { model: host.pinnedModel, why: `${host.pinnedModel}, the model pinned for ${host.label}` }
      : { model: null, why: `${host.label} does not offer its pinned model ${host.pinnedModel}` };
  }
  if (preferred && offered.includes(preferred)) return { model: preferred, why: `${preferred}, the model this task asked for` };
  const memory = host.memoryGb ? soldGbToDecimal(host.memoryGb) : Number.POSITIVE_INFINITY;
  const model = pickBestGeneralModel(offered, { hostMemoryGb: memory, sizes: host.modelSizes });
  if (!model) return { model: null, why: host.memoryGb ? `${host.label} offers no chat model that fits its ${host.memoryGb} GB` : `${host.label} offers no chat model` };
  return {
    model,
    why: host.memoryGb ? `${model}, the largest model it offers that fits its ${host.memoryGb} GB` : `${model}, the largest model it offers (its memory is not configured, so fit is that host's call)`,
  };
}

export function placeTask(input: PlacementInput): Placement {
  const { kind } = input;
  const hosts = input.hosts ?? [];
  if (isEdgeTaskKind(kind)) {
    const edge = hosts.find((h) => h.role === 'edge') ?? null;
    const pick = pickEdgeModel(kind, edge?.models ?? [], edge?.modelSizes ?? {});
    return { decision: 'place', kind, host: edge ? hostOf(edge) : null, model: pick.model, reason: `${EDGE_REASON[kind]}: ${pick.why}`, operatorLine: null };
  }

  const big = kind as BigTaskKind;
  const noun = TASK_NOUN[big];
  const offer = (input.edgeOffer ?? '').trim() || DEFAULT_EDGE_OFFER;
  const refuse = (host: LanHostStatus | null, reason: string, operatorLine: string): Placement =>
    ({ decision: 'refuse', kind, host: host ? hostOf(host) : null, model: null, reason, operatorLine });

  if (input.memoryPressure && PRESSURE_SHED_ORDER.includes(big)) {
    return {
      decision: 'shed', kind, host: null, model: null,
      reason: 'this Mac is under memory pressure; batch work is shed first, voice last',
      operatorLine: `This Mac is short on memory right now, so I've set the ${noun} aside to keep voice and quick answers running; ask again once it settles.`,
    };
  }

  const bigHosts = hosts.filter((h) => h.role === 'big');
  if (bigHosts.length === 0) {
    return refuse(null, 'no big host is configured on the local network',
      `No big host is set up on your network, so I can't run this ${noun}; on this Mac I can ${offer}.`);
  }

  const reachable = bigHosts.filter((h) => h.reachable);
  if (reachable.length === 0) {
    const labels = bigHosts.map((h) => h.label);
    const why = bigHosts.map((h) => `${h.label}: ${h.error ?? 'not verified yet'}`).join('; ');
    const subject = labels.length === 1 ? `The big host ${labels[0]} isn't reachable` : `None of your big hosts (${joinLabels(labels)}) are reachable`;
    return refuse(bigHosts.length === 1 ? bigHosts[0]! : null, `no big host reachable (${why})`, `${subject}, so I can't run this ${noun}; on this Mac I can ${offer}.`);
  }

  // Among reachable hosts with a usable model: the largest model wins, then the faster host, then the id.
  const candidates = reachable
    .map((h) => ({ host: h, pick: pickBigHostModel(h, input.preferredModel) }))
    .filter((c): c is { host: LanHostStatus; pick: { model: string; why: string } } => c.pick.model !== null)
    .sort((a, b) =>
      modelFootprintGb(b.pick.model, b.host.modelSizes[b.pick.model]) - modelFootprintGb(a.pick.model, a.host.modelSizes[a.pick.model])
      || (a.host.latencyMs ?? Infinity) - (b.host.latencyMs ?? Infinity)
      || a.host.id.localeCompare(b.host.id));
  const chosen = candidates[0];
  if (!chosen) {
    const first = reachable[0]!;
    const why = reachable.map((h) => pickBigHostModel(h, input.preferredModel).why).join('; ');
    return refuse(reachable.length === 1 ? first : null, `no reachable big host offers a usable model (${why})`,
      `The big host ${joinLabels(reachable.map((h) => h.label))} is up but offers no model I can use, so I can't run this ${noun}; on this Mac I can ${offer}.`);
  }
  const verified = chosen.host.latencyMs !== null ? `, verified reachable in ${chosen.host.latencyMs} ms` : '';
  return {
    decision: 'place', kind, host: hostOf(chosen.host), model: chosen.pick.model,
    reason: `${kind} needs a big model: ${chosen.host.label}${verified}, serves ${chosen.pick.why}`,
    operatorLine: null,
  };
}

/**
 * The operator line when a placed big host lets the task down: it could not be reached after all (gone since
 * its last probe), it did not finish in time, or it failed partway through (a server error, an empty answer).
 */
export function bigHostFailedLine(kind: BigTaskKind, label: string, how: 'unreachable' | 'timeout' | 'error', edgeOffer?: string): string {
  const noun = TASK_NOUN[kind];
  const offer = (edgeOffer ?? '').trim() || DEFAULT_EDGE_OFFER;
  if (how === 'unreachable') return `The big host ${label} isn't reachable, so I can't run this ${noun}; on this Mac I can ${offer}.`;
  if (how === 'timeout') return `The big host ${label} didn't finish this ${noun} in time, so I stopped waiting; on this Mac I can ${offer}.`;
  return `The big host ${label} failed partway through this ${noun}, so I couldn't finish it; on this Mac I can ${offer}.`;
}

/** The operator line when the payload carries something secret-shaped and so never leaves the Mac. */
export function payloadHeldLine(kind: BigTaskKind, label: string, edgeOffer?: string): string {
  return `This ${TASK_NOUN[kind]} carries something that looks like a secret, so I won't send it to ${label}; on this Mac I can ${(edgeOffer ?? '').trim() || DEFAULT_EDGE_OFFER}.`;
}
