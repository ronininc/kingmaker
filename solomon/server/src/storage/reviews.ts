import { afterGovernedCommit, getDb, withFailClosed } from './db.js';
import { reviewId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import type { ReviewQueueItem, ReviewStatus, Verdict } from '../../../contracts/types.js';

const listeners = new Set<(tenantId: string) => void>();
export function onReviewQueueChanged(listener: (tenantId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function noteReviewQueueChanged(tenantId: string): void {
  afterGovernedCommit(() => {
    for (const listener of [...listeners]) {
      try { listener(tenantId); } catch { /* observers cannot fail a stored review */ }
    }
  });
}

export function createReviewQueueItem(params: {
  decisionId: string;
  tenantId: string;
  userId: string;
  verdict: Verdict;
  query: string;
  framework: string;
  confidence: number;
  escalationReasons: string[];
}): ReviewQueueItem {
  return withFailClosed('createReviewQueueItem', () => {
    const db = getDb();
    const id = reviewId();
    const createdAt = new Date().toISOString();

    db.prepare(`
      INSERT INTO review_queue
        (id, decisionId, tenantId, userId, createdAt, status, verdict, query, framework, confidence, escalationReasons)
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
    `).run(
      id, params.decisionId, params.tenantId, params.userId, createdAt,
      params.verdict, params.query, params.framework, params.confidence,
      JSON.stringify(params.escalationReasons)
    );

    logger.audit('review', 'Review queue item created', { id, decisionId: params.decisionId });
    noteReviewQueueChanged(params.tenantId);
    return getReviewQueueItem(id, params.tenantId)!;
  });
}

export function getReviewQueueItem(id: string, tenantId: string): ReviewQueueItem | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM review_queue WHERE id = ? AND tenantId = ?`).get(id, tenantId) as any;
  if (!row) return null;
  return mapRow(row);
}

export function getReviewItemByDecision(decisionId: string, tenantId: string): ReviewQueueItem | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM review_queue WHERE decisionId = ? AND tenantId = ?`)
    .get(decisionId, tenantId) as any;
  if (!row) return null;
  return mapRow(row);
}

export function listReviewQueue(tenantId: string, status?: ReviewStatus): ReviewQueueItem[] {
  const db = getDb();
  let rows: any[];
  if (status) {
    rows = db.prepare(`SELECT * FROM review_queue WHERE tenantId = ? AND status = ? ORDER BY createdAt DESC`).all(tenantId, status);
  } else {
    rows = db.prepare(`SELECT * FROM review_queue WHERE tenantId = ? ORDER BY createdAt DESC`).all(tenantId);
  }
  return rows.map(mapRow);
}

export function updateReviewStatus(id: string, tenantId: string, status: ReviewStatus): void {
  withFailClosed('updateReviewStatus', () => {
    const db = getDb();
    const before = getReviewQueueItem(id, tenantId);
    if (!before) throw new Error(`Review item not found or wrong tenant: ${id}`);
    if (before.status === status) return;
    const result = db.prepare(`UPDATE review_queue SET status = ? WHERE id = ? AND tenantId = ?`).run(status, id, tenantId);
    if (result.changes === 0) throw new Error(`Review item not found or wrong tenant: ${id}`);
    logger.audit('review', 'Review status updated', { id, tenantId, status });
    noteReviewQueueChanged(tenantId);
  });
}

function mapRow(row: any): ReviewQueueItem {
  return {
    id: row.id,
    decisionId: row.decisionId,
    tenantId: row.tenantId,
    userId: row.userId,
    createdAt: row.createdAt,
    status: row.status as ReviewStatus,
    verdict: row.verdict as Verdict,
    query: row.query,
    framework: row.framework,
    confidence: row.confidence,
    escalationReasons: JSON.parse(row.escalationReasons || '[]'),
  };
}
