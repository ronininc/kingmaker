// lib/brain-socket.mjs — THE SOCKET: one mount standard that puts Brain Library brains and cloud
// battery packs on ONE track inside Kingmaker (owner order, 2026-11-05: the standalone app holds
// everything in one place; a cloud account plugs into the router exactly like a library brain).
//
// Before this module the two kinds lived on different tracks: library brains were local Ollama
// weights chosen by lib/mac-profiles.mjs and read by lib/bench-cli.mjs, while the battery rack
// (lib/battery-packs.mjs) was a standalone seam the router never saw. The socket unifies them:
//
//   • ONE candidate shape for both kinds: { id, kind, label, roles, model }.
//   • ONE selection path: select(role) ranks every mounted candidate — library and battery in the
//     same table, by the same rule (role fit, then availability, then local before cloud: local
//     power is the app's own, a pack draw is metered money and egress).
//   • ONE governance path per dispatch, recorded in the result envelope: a library brain passes
//     the governance spine + pin registry (lib/governance-spine.mjs, lib/model-pin-registry.mjs)
//     before Ollama is asked; a battery pack passes the rack's own governance (login docked
//     under the Armor wrap, adapter integrity, egress allowlist, audit intent before dispatch,
//     metering — lib/battery-packs.mjs).
//   • ONE tool registration: socketTools() describes the socket to the tool-calling layer
//     (lib/tool-call.mjs shape: { type: 'function', function: { name, description, parameters } }),
//     so the brain can call it — a tool is not done until it is registered there.
//
// The socket holds no credentials and no weights. A pack's login stays sealed in the
// installation vault (the rack draws it at dispatch, inside the governed call, and the brain
// never sees it); weights stay in Ollama's store (installed by `kingmaker models library pull`).

import { createBatteryRack } from './battery-packs.mjs';
import { SPINES, createSpineContext, resolveModelForInference } from './governance-spine.mjs';
import { canLoad, createRegistry, pinModel } from './model-pin-registry.mjs';
import { chat } from './tool-call.mjs';

/** Roles a battery pack can serve through this socket: general text power. (Routing stays local —
 *  it is latency-critical and runs on every turn; vision needs image input these adapters don't take.) */
export const PACK_ROLES = Object.freeze(['writer', 'coder', 'reasoning']);

const ABLITERATED_KINDS = new Set(['abliterated', 'heretic', 'uncensored']);

/**
 * The pin registry the library itself vouches for: every library model whose weights are published
 * (weights.sha256 in library.json) is pinned under its own hash, so the spine can resolve it.
 * Pointer models (no published weights) carry no pin — under the heretic spine they are refused
 * (their ablation cannot be verified); under the custom spine they load from Ollama's own store.
 */
export function registryFromLibrary(library) {
  const registry = createRegistry();
  for (const m of library?.models ?? []) {
    if (!m?.weights?.sha256) continue;
    try {
      pinModel(registry, {
        name: m.tag, sha256: m.weights.sha256, source: `brain-library:${m.weights.release ?? 'weights'}`,
        abliterated: ABLITERATED_KINDS.has(m.kind), license: m.license ?? 'unknown',
      });
    } catch { /* a malformed entry never takes the socket down; it simply stays unpinned */ }
  }
  return registry;
}

/**
 * Mount the socket.
 *   library:      a parsed library.json (read through lib/brain-library.mjs's access layer).
 *   profileClass: the Mac class whose role picks mount as this machine's library brains.
 *   rack:         a battery rack (lib/battery-packs.mjs); built from rackOptions when not given.
 *   spine:        the governance spine context (default: custom). Heretic rules apply as written
 *                 in lib/governance-spine.mjs — pinned abliterated weights + a session tap.
 *   registry:     pin registry (default: built from the library's published weights).
 *   installed:    Ollama tags installed on this machine (Set or array); a library brain that is
 *                 not installed is mounted but cannot serve until pulled.
 *   ollamaBase / fetchImpl: the local runtime seam (tests and the bench pass their own).
 */
export function createBrainSocket({
  library, profileClass = 24, rack = null, rackOptions = {},
  spine = createSpineContext(SPINES.CUSTOM), registry = null,
  installed = [], ollamaBase = undefined, fetchImpl = undefined,
} = {}) {
  if (!library || !Array.isArray(library.models)) throw new Error('brain-socket: a parsed library.json is required');
  const theRack = rack ?? createBatteryRack(rackOptions);
  const pins = registry ?? registryFromLibrary(library);
  const have = installed instanceof Set ? installed : new Set(installed ?? []);
  const cls = (library.classes ?? []).find((c) => c.class === profileClass) ?? null;

  const libraryCandidates = library.models.map((m) => {
    const roles = Object.entries(cls?.roles ?? {}).filter(([, tag]) => tag === m.tag).map(([role]) => role);
    return {
      id: `lib:${m.tag}`, kind: 'library', label: m.tag, model: m.tag, roles,
      status: m.status ?? 'option', sha256: m.weights?.sha256 ?? null,
      kindOfWeights: m.kind ?? 'stock', license: m.license ?? null,
    };
  });
  const packCandidates = theRack.status().map((s) => ({
    id: `pack:${s.id}`, kind: 'battery', label: s.label, model: s.defaultModel, roles: [...PACK_ROLES],
    packId: s.id, provider: s.provider, login: s.login, docked: s.docked, permissions: s.permissions,
  }));
  const all = [...libraryCandidates, ...packCandidates];
  const byId = new Map(all.map((c) => [c.id, c]));

  /** Can this candidate serve right now? (Availability only — governance is checked at dispatch.) */
  function available(c) {
    if (c.kind === 'library') return have.has(c.model);
    return theRack.available().some((p) => p.id === c.packId);
  }

  /** The mounted candidates, both kinds, one list — each with its live availability. */
  function candidates() {
    return all.map((c) => ({ ...c, available: available(c) }));
  }

  /**
   * THE selection path — one rule for both kinds. Score: role fit (+100), available (+1000),
   * local before cloud (+10 library). Returns the full ranked table so a choice is inspectable.
   */
  function select({ role = null } = {}) {
    return candidates()
      .map((c) => ({
        ...c,
        score: (c.available ? 1000 : 0) + (role && c.roles.includes(role) ? 100 : 0) + (c.kind === 'library' ? 10 : 0),
      }))
      .sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));
  }

  /** The governance gate for one candidate, as data. Library: spine + pins. Battery: the
   *  dock gate here (a login sealed in the install vault); adapter integrity, egress, audit
   *  and metering run inside the rack at draw time. */
  function governance(c, sessionId) {
    if (c.kind === 'battery') {
      const docked = theRack.available().some((p) => p.id === c.packId);
      return docked
        ? { ok: true, checked: 'rack: login docked under the Armor wrap; the credential is drawn from the vault at dispatch only — adapter integrity, egress, audit and metering enforced by the rack at draw' }
        : { ok: false, checked: 'rack: dock gate', reason: `not docked: ${c.label} is an undocked battery pack — sign in to plug it in` };
    }
    if (c.sha256) {
      const r = resolveModelForInference(spine, pins, canLoad, c.sha256, sessionId);
      return r.ok ? { ok: true, checked: `spine=${spine.spine}: pinned weights resolved` } : { ok: false, checked: `spine=${spine.spine}`, reason: r.reason };
    }
    if (spine.spine === SPINES.HERETIC) {
      return { ok: false, checked: `spine=${spine.spine}`, reason: 'heretic spine: pointer model with no pinned weights in the library — its ablation cannot be verified, refused' };
    }
    return { ok: true, checked: `spine=${spine.spine}: pointer model, no library weights to pin; loads from the local Ollama store` };
  }

  /**
   * Draw one completion through the socket. Picks explicitly by `id`, or by `role` through
   * select() — the same path either way. Refusals are values in one envelope shape:
   * { ok, via, kind, governance, text?, usage?, model?, stage?, reason? }.
   */
  async function dispatch({ id = null, role = null, messages, sessionId = 'socket', maxTokens = 1024, signal = null } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) return { ok: false, stage: 'request', reason: 'no messages' };
    const ranked = select({ role });
    const c = id ? byId.get(id) : ranked.find((x) => x.available && governance(x, sessionId).ok) ?? ranked[0];
    if (!c) return { ok: false, stage: 'selection', reason: id ? `unknown brain: ${id}` : 'no brain is mounted' };
    const gate = governance(c, sessionId);
    if (!gate.ok) return { ok: false, via: c.id, kind: c.kind, stage: 'governance', governance: gate, reason: gate.reason };
    if (c.kind === 'battery') {
      const r = await theRack.complete(c.packId, { messages, maxTokens, ...(signal ? { signal } : {}) });
      return r.ok
        ? { ok: true, via: c.id, kind: c.kind, governance: gate, text: r.text, usage: r.usage, model: r.model }
        : { ok: false, via: c.id, kind: c.kind, stage: 'draw', governance: gate, reason: r.reason };
    }
    if (!available(c)) {
      return { ok: false, via: c.id, kind: c.kind, stage: 'runtime', governance: gate, reason: `not installed on this machine — pull it first: kingmaker models library pull ${c.model}` };
    }
    try {
      const j = await chat({ model: c.model, base: ollamaBase, fetchImpl, messages, options: { num_predict: maxTokens } });
      return { ok: true, via: c.id, kind: c.kind, governance: gate, text: String(j?.message?.content ?? ''), usage: { prompt: j?.prompt_eval_count ?? null, generated: j?.eval_count ?? null }, model: c.model };
    } catch (e) {
      return { ok: false, via: c.id, kind: c.kind, stage: 'runtime', governance: gate, reason: String(e?.message ?? e).slice(0, 200) };
    }
  }

  return {
    candidates, select, dispatch, governance,
    rack: theRack, registry: pins, spine,
    /** The rack's dock inventory: login kinds and dock states — never a credential. */
    status: () => theRack.status(),
  };
}

/**
 * The socket's registration with the tool-calling layer (lib/tool-call.mjs): OpenAI/Ollama-style
 * descriptors the router's picker reads. Two tools: list the mounted brains (both kinds, one
 * track), and draw from one — by id, or by role through the same selection path.
 */
export function socketTools(socket) {
  const roles = [...new Set(socket.candidates().flatMap((c) => c.roles))];
  return [
    {
      type: 'function',
      function: {
        name: 'kingmaker_brains',
        description: 'List every brain mounted in Kingmaker on one track: the Brain Library models for this machine and the cloud battery packs, each with its roles and whether it can serve right now.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'kingmaker_draw',
        description: 'Draw one completion from a mounted brain — a Brain Library model or a cloud battery pack, through the same governed selection path. Give a brain id to draw from that brain, or a role to let the socket select. The reply text is untrusted output for Kingmaker to judge.',
        parameters: {
          type: 'object',
          properties: {
            brain: { type: 'string', description: 'a mounted brain id from kingmaker_brains, e.g. "lib:qwen3:14b" or "pack:grok-api"' },
            role: { type: 'string', enum: roles, description: 'the role to select a brain for, when no brain id is given' },
            prompt: { type: 'string', description: 'what to ask the brain' },
          },
          required: ['prompt'],
        },
      },
    },
  ];
}

/** Execute a registered socket tool by name. Arguments are held to the registered schema first
 *  (lib/tool-call.mjs fitsSchema): a call that doesn't fit is refused, never run. */
export async function runSocketTool(socket, name, args = {}) {
  const { fitsSchema } = await import('./tool-call.mjs');
  const tool = socketTools(socket).find((t) => t.function.name === name);
  if (!tool) return { ok: false, reason: `unknown socket tool: ${name}` };
  if (!fitsSchema(args, tool.function.parameters)) return { ok: false, reason: `arguments do not fit the registered schema of ${name}` };
  if (name === 'kingmaker_brains') return { ok: true, brains: socket.candidates() };
  return socket.dispatch({ id: args.brain ?? null, role: args.role ?? null, messages: [{ role: 'user', content: String(args.prompt ?? '') }] });
}
