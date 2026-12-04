// registerAgentLoop() — wires the WP2 package into the control-surface registry:
//   CS_KEYS.catalog      → ControlToolCatalog (union of every ToolProvider, 5 s cache, cs_tool_overrides)
//   CS_KEYS.plannerModel → OllamaPlannerModel (never pulls on its own)
//   CS_KEYS.agent        → ControlAgentLoop (claims + runTurn)
//   broker continuation 'agent' → registered now when the WP1 broker is already registered, otherwise lazily on
//   the first claims()/runTurn() (and on two boot retries), so the order of the index.ts blocks does not matter.
import { CS_KEYS, getControlService, registerControlService, type ActionBroker } from '../contracts.js';
import { ControlAgentLoop, type AgentBudgets } from './agent-loop.js';
import { ControlToolCatalog } from './catalog.js';
import { OllamaPlannerModel } from './planner-model.js';
import { AgentRunStore } from './run-store.js';

/** WP2-private registry key for the run store (read by routes/agent.ts). */
export const AGENT_RUN_STORE_KEY = 'agent.runStore';
export const AGENT_CONTINUATION_ORIGIN = 'agent';

export interface RegisteredAgentLoop { catalog: ControlToolCatalog; plannerModel: OllamaPlannerModel; agent: ControlAgentLoop; store: AgentRunStore; ensureContinuation: () => boolean }

export function registerAgentLoop(opts: { now?: () => number; budgets?: Partial<AgentBudgets>; retrievalMinScore?: number; installBootRetries?: boolean } = {}): RegisteredAgentLoop {
  const catalog = new ControlToolCatalog({ now: opts.now });
  const store = new AgentRunStore({ now: opts.now });
  const plannerModel = new OllamaPlannerModel({ cacheMs: 15_000 });
  const registeredWith = new WeakSet<object>();
  let agent: ControlAgentLoop | null = null;
  const ensureContinuation = (): boolean => {
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    if (!broker || !agent) return false;
    if (!registeredWith.has(broker)) {
      broker.registerContinuation(AGENT_CONTINUATION_ORIGIN, agent.continuation);
      registeredWith.add(broker);
    }
    return true;
  };
  agent = new ControlAgentLoop({ store, now: opts.now, budgets: opts.budgets, retrievalMinScore: opts.retrievalMinScore, ensureContinuation: () => { ensureContinuation(); } });
  registerControlService(CS_KEYS.catalog, catalog);
  registerControlService(CS_KEYS.plannerModel, plannerModel);
  registerControlService(CS_KEYS.agent, agent);
  registerControlService(AGENT_RUN_STORE_KEY, store);
  ensureContinuation();
  if (opts.installBootRetries !== false) {
    setImmediate(() => { ensureContinuation(); });
    const t = setTimeout(() => { ensureContinuation(); }, 2_000);
    t.unref?.();
  }
  return { catalog, plannerModel, agent, store, ensureContinuation };
}
