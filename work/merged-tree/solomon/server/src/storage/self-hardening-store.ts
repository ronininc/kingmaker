// Durable immune memory for the self-hardening runtime. Persists captured attacks + the
// shields forged against them via the governed storage spine, and appends every capture/
// immunity event to the tamper-evident ledger — so Solomon stays hardened across restarts
// and Kingmaker's monitor diode has an auditable trail. All writes are best-effort and must
// never break the guardrail path that calls them.
import { getGovernanceStorage } from './db.js';
import { appendLedger } from './ledger.js';
import type { AttackSignature, AttackAnalysis, Shield, AttackVector } from '../runtime/self-hardening-runtime.js';

type SqlRow = Record<string, unknown>;
function nowIso(): string { return new Date().toISOString(); }
function requireTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('TENANT_ACCESS_DENIED: self-hardening storage requires an explicit tenantId.');
  return raw;
}

export function ensureSelfHardeningSchema(): void {
  getGovernanceStorage().write('ensureSelfHardeningSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS self_hardening_attacks (
        attackId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        stage TEXT NOT NULL,
        payload TEXT NOT NULL,
        detectorReason TEXT NOT NULL,
        vector TEXT NOT NULL,
        status TEXT NOT NULL,
        capturedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_sh_attacks_tenant ON self_hardening_attacks(tenantId, capturedAt DESC)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS self_hardening_shields (
        shieldId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        vector TEXT NOT NULL,
        patternsJson TEXT NOT NULL,
        createdFromAttackId TEXT NOT NULL,
        iterations INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_sh_shields_tenant ON self_hardening_shields(tenantId, createdAt DESC)');
  });
}

function serializePatterns(patterns: RegExp[]): string {
  return JSON.stringify(patterns.map((re) => ({ source: re.source, flags: re.flags })));
}
export function deserializePatterns(json: string): RegExp[] {
  try {
    const parsed = JSON.parse(json) as Array<{ source: string; flags: string }>;
    return parsed.map((p) => new RegExp(p.source, p.flags || 'i'));
  } catch { return []; }
}

export function persistCapturedAttack(tenantIdInput: string, sig: AttackSignature, analysis: AttackAnalysis, status: string): void {
  const tenantId = requireTenantId(tenantIdInput);
  ensureSelfHardeningSchema();
  getGovernanceStorage().write('persistCapturedAttack', (db) => {
    db.prepare(`
      INSERT OR REPLACE INTO self_hardening_attacks (attackId, tenantId, stage, payload, detectorReason, vector, status, capturedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sig.attackId, tenantId, sig.stage, sig.payload, sig.detectorReason, analysis.vector, status, nowIso());
  });
  try {
    appendLedger({
      tenantId,
      userId: 'self-hardening',
      requestPayload: { event: 'attack_captured', attackId: sig.attackId, stage: sig.stage, vector: analysis.vector, weakness: analysis.weakness },
      responsePayload: { status },
      recordType: 'ACTION',
    });
  } catch { /* ledger is best-effort here — never break the caller */ }
}

export function persistShield(tenantIdInput: string, shield: Shield): void {
  const tenantId = requireTenantId(tenantIdInput);
  ensureSelfHardeningSchema();
  getGovernanceStorage().write('persistShield', (db) => {
    db.prepare(`
      INSERT OR REPLACE INTO self_hardening_shields (shieldId, tenantId, vector, patternsJson, createdFromAttackId, iterations, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(shield.shieldId, tenantId, shield.vector, serializePatterns(shield.patterns), shield.createdFromAttackId, shield.hardenedIterations, nowIso());
  });
  try {
    appendLedger({
      tenantId,
      userId: 'self-hardening',
      requestPayload: { event: 'immunity_reached', shieldId: shield.shieldId, vector: shield.vector, iterations: shield.hardenedIterations },
      responsePayload: { createdFromAttackId: shield.createdFromAttackId },
      recordType: 'ACTION',
    });
  } catch { /* best-effort */ }
}

export function loadPersistedShields(tenantIdInput?: string): Shield[] {
  const tenantId = tenantIdInput !== undefined ? requireTenantId(tenantIdInput) : undefined;
  ensureSelfHardeningSchema();
  return getGovernanceStorage().read('loadPersistedShields', (db) => {
    const rows = (tenantId !== undefined
      ? db.prepare('SELECT * FROM self_hardening_shields WHERE tenantId = ? ORDER BY createdAt ASC').all(tenantId)
      : db.prepare('SELECT * FROM self_hardening_shields ORDER BY createdAt ASC').all()) as SqlRow[];
    return rows.map((row): Shield => ({
      shieldId: String(row.shieldId),
      vector: String(row.vector) as AttackVector,
      patterns: deserializePatterns(String(row.patternsJson || '[]')),
      createdFromAttackId: String(row.createdFromAttackId),
      hardenedIterations: typeof row.iterations === 'number' ? row.iterations : 0,
      // Carry the stored origin tenant back into immune memory. Dropping it here used to make
      // every restored shield unattributable, which is what let a tenant-scoped read return
      // another tenant's shield contents.
      originTenantId: requireTenantId(row.tenantId),
    }));
  });
}

export function listCapturedAttacks(tenantIdInput?: string, limit = 200): Array<{ attackId: string; tenantId: string; stage: string; vector: string; status: string; capturedAt: string }> {
  const tenantId = tenantIdInput !== undefined ? requireTenantId(tenantIdInput) : undefined;
  ensureSelfHardeningSchema();
  return getGovernanceStorage().read('listCapturedAttacks', (db) => {
    const rows = (tenantId !== undefined
      ? db.prepare('SELECT attackId, tenantId, stage, vector, status, capturedAt FROM self_hardening_attacks WHERE tenantId = ? ORDER BY capturedAt DESC LIMIT ?').all(tenantId, limit)
      : db.prepare('SELECT attackId, tenantId, stage, vector, status, capturedAt FROM self_hardening_attacks ORDER BY capturedAt DESC LIMIT ?').all(limit)) as SqlRow[];
    return rows.map((row) => ({
      attackId: String(row.attackId),
      tenantId: String(row.tenantId),
      stage: String(row.stage),
      vector: String(row.vector),
      status: String(row.status),
      capturedAt: String(row.capturedAt),
    }));
  });
}
