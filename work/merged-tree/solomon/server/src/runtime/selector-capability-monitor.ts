import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCapabilityScoutState, type CapabilityObservation } from './capability-scout.js';
import { getLocalSolomonEngineInstallation, type EngineInstallationResolution } from './engine-installation.js';
import { rankCapabilitiesForNeed } from '../intelligence/capability-ranking.js';
import type { EngineActivation } from './engine-knowledge-router.js';
import { logger } from '../utils/logging.js';

const root = join(process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'capability-scout');
const file = join(root, 'selector-needs.json');
// These are concrete installation dependencies, not names inferred from prose.
const dependencies: Record<string, string[]> = {
  conductor: ['core.orchestration'], evidence: ['core.evidence'], codegen: ['codegen.solomon'],
  titan: ['titan.stack'], blender: ['titan.blender'], godot: ['spatial.godot'],
  openaleph: ['intelligence.openaleph'], fabrication: ['fabrication.manifold', 'fabrication.openscad', 'fabrication.freecad'],
};
const ready = new Set(['BUNDLED_READY', 'MANAGED_RUNTIME_READY', 'DISTRIBUTED_RUNTIME_READY']);
export interface SelectorCapabilityNeed {
  id: string; tenantId: string; engineId: string; requestId: string; checkedAt: string;
  status: 'REQUIRES_HARDWARE' | 'REQUIRES_INTEGRATION' | 'REQUIRES_EVALUATION' | 'RESOLVED';
  reason: string;
  candidates: Array<{ id: string; repository: string; status: CapabilityObservation['status']; fit: number }>;
  // Finding/staging a repository never proves its adapter works or installs it.
  implementationApplied: false;
}

export function assessSelectedCapabilityGaps(input: {
  query: string; engines: EngineActivation[]; installation: EngineInstallationResolution[]; observations: CapabilityObservation[];
}): Array<Omit<SelectorCapabilityNeed, 'id' | 'tenantId' | 'requestId' | 'checkedAt'>> {
  return input.engines.filter(engine => engine.role === 'REQUIRED').flatMap(engine => {
    const ids = dependencies[engine.id];
    if (!ids) return [];
    const installed = input.installation.filter(item => ids.includes(item.engineId));
    // Alternative backends (e.g. CAD) need one usable lane, not every product.
    if (installed.some(item => ready.has(item.state))) return [];
    const candidates = rankCapabilitiesForNeed(`${engine.id} ${input.query}`, input.observations, input.observations.length)
      .filter(item => item.fit >= 0.4 && ['CURRENT', 'STAGED', 'WORKER_REQUIRED', 'DISCOVERED'].includes(item.observation.status))
      .slice(0, 3).map(item => ({ id: item.observation.id, repository: item.observation.repository, status: item.observation.status, fit: item.fit }));
    const hardware = installed.length > 0 && installed.every(item => item.state === 'UNSUPPORTED_DEVICE');
    return [{ engineId: engine.id, status: hardware ? 'REQUIRES_HARDWARE' as const : candidates.some(item => item.status === 'CURRENT' || item.status === 'STAGED') ? 'REQUIRES_EVALUATION' as const : 'REQUIRES_INTEGRATION' as const,
      reason: installed.length ? installed.map(item => `${item.engineId}: ${item.state}`).join('; ') : `No installation is registered for ${engine.id}.`,
      candidates, implementationApplied: false as const }];
  });
}

export function getSelectorCapabilityNeeds(tenantId: string): SelectorCapabilityNeed[] {
  try { return (JSON.parse(readFileSync(file, 'utf8')) as SelectorCapabilityNeed[]).filter(item => item.tenantId === tenantId); }
  catch { return []; }
}

// Coalesce work by tenant/engine. The selector continues immediately; no model,
// download, narration, dashboard, or engine execution runs in this background job.
const pending = new Map<string, { tenantId: string; requestId: string; query: string; engines: EngineActivation[] }>();
let scheduled = false;
export function observeSelectedCapabilities(input: { tenantId: string; requestId: string; query: string; engines: EngineActivation[]; directToolResolved?: boolean }): void {
  if (input.directToolResolved) return;
  for (const engine of input.engines.filter(item => item.role === 'REQUIRED')) {
    pending.set(`${input.tenantId}:${engine.id}`, { ...input, query: input.query.slice(0, 500), engines: [engine] });
  }
  if (scheduled || !pending.size) return;
  scheduled = true;
  setImmediate(() => {
    try {
      const batch = [...pending.values()]; pending.clear();
      const installation = getLocalSolomonEngineInstallation().engines;
      const scout = getCapabilityScoutState();
      const observations = [...scout.observations, ...scout.discoveries];
      let history: SelectorCapabilityNeed[];
      try { history = JSON.parse(readFileSync(file, 'utf8')); } catch { history = []; }
      const records = new Map(history.map(item => [item.id, item]));
      for (const task of batch) {
        const checkedAt = new Date().toISOString();
        const gaps = assessSelectedCapabilityGaps({ ...task, installation, observations });
        for (const engine of task.engines) {
          const id = createHash('sha256').update(`${task.tenantId}:${engine.id}`).digest('hex').slice(0, 24);
          const gap = gaps.find(item => item.engineId === engine.id);
          if (gap) records.set(id, { ...gap, id, tenantId: task.tenantId, requestId: task.requestId, checkedAt });
          else if (records.has(id)) records.set(id, { ...records.get(id)!, status: 'RESOLVED', candidates: [], checkedAt, requestId: task.requestId });
        }
      }
      mkdirSync(root, { recursive: true });
      writeFileSync(`${file}.next`, JSON.stringify([...records.values()].sort((a, b) => a.checkedAt.localeCompare(b.checkedAt)).slice(-200)), { mode: 0o600 });
      renameSync(`${file}.next`, file);
    } catch (error) { logger.warn('selector-capability', 'Background assessment failed', { error: String(error) }); }
    finally { scheduled = false; }
  });
}
