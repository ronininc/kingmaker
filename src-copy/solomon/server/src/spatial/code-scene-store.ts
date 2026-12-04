// Per-node persistence for code-exploration scenes — another isolated per-node consumer
// (compaction #2): each code environment lives in the `codespace` node DB, keyed by id.
import { getNodeRecords, putNodeRecord } from '../storage/db.js';
import type { CodeScene } from './code-exploration-engine.js';

const CODE_NODE = 'codespace';

export function saveCodeScene(tenantId: string, scene: CodeScene): void {
  putNodeRecord(CODE_NODE, { tenantId, kind: 'codescene', key: scene.environmentId, value: scene });
}

export function loadCodeScene(tenantId: string, environmentId: string): CodeScene | null {
  return getNodeRecords<CodeScene>(CODE_NODE, { tenantId, kind: 'codescene', key: environmentId })[0] ?? null;
}

export function listCodeScenes(tenantId: string): string[] {
  return getNodeRecords<CodeScene>(CODE_NODE, { tenantId, kind: 'codescene' }).map((s) => s.environmentId);
}
