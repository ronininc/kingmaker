import type { EngineProcessSnapshot, EngineProcessSpec, ParkResult } from './engine-process-lifecycle.js';
import { getManagedEngineProcess, parkEngineProcess, startEngineProcess } from './engine-process-lifecycle.js';

type EngineSpecMap = Record<string, EngineProcessSpec>;

const activeStages = new Map<string, Set<string>>();

function normalizedEngine(value: string): string {
  return String(value).trim().toUpperCase();
}

/**
 * Operator-owned process declarations. Keeping commands in configuration avoids
 * turning a production request into an arbitrary-command surface.
 *
 * Example:
 *   SOLOMON_MANAGED_ENGINE_PROCESSES_JSON='{"TITAN":{"command":"/opt/solomon/titan","args":["serve"]}}'
 */
export function configuredProductionEngineSpecs(env: NodeJS.ProcessEnv = process.env): EngineSpecMap {
  const raw = String(env.SOLOMON_MANAGED_ENGINE_PROCESSES_JSON ?? '').trim();
  if (!raw) return {};
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return {}; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const specs: EngineSpecMap = {};
  for (const [engine, candidate] of Object.entries(value as Record<string, unknown>)) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const input = candidate as Record<string, unknown>;
    if (typeof input.command !== 'string' || !input.command.trim()) continue;
    if (input.args !== undefined && (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== 'string'))) continue;
    if (input.env !== undefined && (!input.env || typeof input.env !== 'object' || Array.isArray(input.env) || Object.values(input.env as Record<string, unknown>).some((entry) => typeof entry !== 'string'))) continue;
    const memoryBudgetMb = input.memoryBudgetMb === undefined ? undefined : Number(input.memoryBudgetMb);
    if (memoryBudgetMb !== undefined && (!Number.isFinite(memoryBudgetMb) || memoryBudgetMb <= 0)) continue;
    specs[normalizedEngine(engine)] = {
      command: input.command.trim(),
      ...(input.args ? { args: [...input.args as string[]] } : {}),
      ...(input.env ? { env: { ...input.env as Record<string, string> } } : {}),
      ...(memoryBudgetMb !== undefined ? { memoryBudgetMb } : {}),
    };
  }
  return specs;
}

/** Start the configured engine for a real production stage. Concurrent stages share it. */
export async function beginManagedProductionStage(
  engine: string,
  stageId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<EngineProcessSnapshot | null> {
  const id = normalizedEngine(engine);
  const token = String(stageId).trim();
  if (!id || !token) return null;
  const spec = configuredProductionEngineSpecs(env)[id];
  if (!spec) return null;

  const stages = activeStages.get(id) ?? new Set<string>();
  stages.add(token);
  activeStages.set(id, stages);
  try {
    return await startEngineProcess(id, spec);
  } catch (error) {
    stages.delete(token);
    if (stages.size === 0) activeStages.delete(id);
    throw error;
  }
}

/** Park only after the last concurrent production stage using this engine settles. */
export async function finishManagedProductionStage(engine: string, stageId: string): Promise<ParkResult | null> {
  const id = normalizedEngine(engine);
  const stages = activeStages.get(id);
  if (!stages) return null;
  stages.delete(String(stageId).trim());
  if (stages.size > 0) return null;
  activeStages.delete(id);
  return parkEngineProcess(id);
}

export function managedProductionStageCount(engine: string): number {
  return activeStages.get(normalizedEngine(engine))?.size ?? 0;
}

export function managedProductionEngineSnapshot(engine: string): EngineProcessSnapshot | null {
  return getManagedEngineProcess(normalizedEngine(engine));
}
