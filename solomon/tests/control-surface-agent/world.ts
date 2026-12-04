// Builds a hermetic control-surface "world" for the WP2 suites: fake WP1 authority services, fake tool
// providers, a fake AppDirectory and goals context, then the REAL agent package via registerAgentLoop().
import * as C from '../../server/src/runtime/control-surface/contracts.js';
import {
  FakeAppDirectory, FakeBroker, FakeBrowser, FakeEffectModel, FakeEventBus, FakeGate, FakeGoals, FakeMac, ScriptedPlanner,
  githubMcp, mailMcp, type FakeMcpServer,
} from './fakes.js';

export const AGENT_MODULE = '../../server/src/runtime/control-surface/agent/register.js';

export interface World {
  tenantId: string;
  bus: FakeEventBus; effect: FakeEffectModel; broker: FakeBroker; gate: FakeGate;
  mac: FakeMac; browser: FakeBrowser; github: FakeMcpServer; mail: FakeMcpServer | null; goals: FakeGoals; apps: FakeAppDirectory;
  agent: C.AgentLoop; catalog: C.ToolCatalog;
  reg: Record<string, unknown>;
}

export async function loadAgentPackage(): Promise<Record<string, any>> {
  try {
    return await import(AGENT_MODULE);
  } catch (error) {
    throw new Error(`BEFORE-FIX: the WP2 agent package is not present (${(error as Error).message.split('\n')[0]}) — there is no general catalog-driven observe→plan→gate→act→verify loop to call.`);
  }
}

export async function buildWorld(opts: {
  tenantId?: string; planner?: C.PlannerModel | null; now?: () => number; budgets?: Record<string, number>;
  withMail?: boolean; withGoalsContext?: boolean; env?: NodeJS.ProcessEnv; skipAuthority?: Array<'broker' | 'gate' | 'effect'>;
} = {}): Promise<World> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  C.resetControlSurfaceForTests();
  const tenantId = opts.tenantId ?? 'tenant-wp2';
  const bus = new FakeEventBus();
  const effect = new FakeEffectModel();
  const broker = new FakeBroker(bus, opts.env ?? process.env);
  const gate = new FakeGate(broker, effect, bus);
  C.registerControlService(C.CS_KEYS.events, bus);
  if (!opts.skipAuthority?.includes('effect')) C.registerControlService(C.CS_KEYS.effect, effect);
  if (!opts.skipAuthority?.includes('broker')) C.registerControlService(C.CS_KEYS.broker, broker);
  if (!opts.skipAuthority?.includes('gate')) C.registerControlService(C.CS_KEYS.gate, gate);
  const mac = new FakeMac();
  const browser = new FakeBrowser();
  const github = githubMcp();
  const mail = opts.withMail ? mailMcp() : null;
  const goals = new FakeGoals();
  const apps = new FakeAppDirectory();
  for (const p of [mac, browser, github, goals, ...(mail ? [mail] : [])]) C.registerToolProvider(p);
  C.registerControlService(C.CS_KEYS.appDirectory, apps);
  if (opts.withGoalsContext !== false) C.registerControlService(C.CS_KEYS.goals, goals);
  const mod = await loadAgentPackage();
  const reg = mod.registerAgentLoop({ now: opts.now, budgets: opts.budgets, installBootRetries: false });
  // The planner model is resolved from the registry at run time, so a test can swap in a scripted one.
  C.registerControlService(C.CS_KEYS.plannerModel, opts.planner ?? new ScriptedPlanner([], 'none', false));
  const agent = C.getControlService<C.AgentLoop>(C.CS_KEYS.agent);
  const catalog = C.getControlService<C.ToolCatalog>(C.CS_KEYS.catalog);
  if (!agent || !catalog) throw new Error('registerAgentLoop() did not register CS_KEYS.agent and CS_KEYS.catalog');
  return { tenantId, bus, effect, broker, gate, mac, browser, github, mail, goals, apps, agent, catalog, reg };
}
