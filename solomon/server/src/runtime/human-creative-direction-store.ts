import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chainedHash, GENESIS_HASH, sha256 } from '../utils/hashing.js';
import { getNodesDir, safeTenantSegment } from '../utils/runtime-paths.js';
import {
  compileHumanCreativeDirection,
  type HumanCreativeAnswers,
  type HumanCreativeField,
} from './human-creative-direction.js';
import type { HumanCreativeDirection } from './media-direction-control.js';

export interface HumanCreativeAnswerRevision {
  revision: number;
  field: HumanCreativeField;
  value: string;
  source: 'OPERATOR_RESPONSE';
  createdAt: string;
  previousDigest: string;
  digest: string;
}

export interface HumanCreativeIntakeRecord {
  schemaVersion: 'solomon-human-creative-intake-v1';
  tenantId: string;
  taskId: string;
  domain: 'media' | 'fabrication';
  answers: HumanCreativeAnswers;
  revisions: HumanCreativeAnswerRevision[];
  revision: number;
  chainHead: string;
  compiledDirection: HumanCreativeDirection | null;
  createdAt: string;
  updatedAt: string;
}

const FIELDS = new Set<HumanCreativeField>(['purposeAudience', 'meaningStory', 'visualTaste', 'mustHave', 'mustAvoid', 'successTest']);

function required(value: unknown, label: string, max = 4_000): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > max) throw new Error(`HUMAN_CREATIVE_${label}_INVALID`);
  return normalized;
}

function recordPath(tenantId: string, taskId: string): string {
  const dir = join(getNodesDir(), 'human-creative-intake', safeTenantSegment(tenantId, 'tenant', 80));
  mkdirSync(dir, { recursive: true });
  return join(dir, `${sha256(taskId)}.json`);
}

function persist(record: HumanCreativeIntakeRecord): HumanCreativeIntakeRecord {
  const next = { ...record, updatedAt: new Date().toISOString() };
  const path = recordPath(next.tenantId, next.taskId);
  const temporary = `${path}.${process.pid}.next`;
  writeFileSync(temporary, JSON.stringify(next, null, 2), 'utf8');
  renameSync(temporary, path);
  return next;
}

export function getHumanCreativeIntake(tenantValue: unknown, taskValue: unknown): HumanCreativeIntakeRecord | null {
  const tenantId = required(tenantValue, 'TENANT', 200);
  const taskId = required(taskValue, 'TASK', 240);
  const path = recordPath(tenantId, taskId);
  if (!existsSync(path)) return null;
  const record = JSON.parse(readFileSync(path, 'utf8')) as HumanCreativeIntakeRecord;
  if (record.tenantId !== tenantId || record.taskId !== taskId) throw new Error('HUMAN_CREATIVE_IDENTITY_MISMATCH');
  return record;
}

/** Append an exact operator answer. Re-answering a field creates a new revision;
 * the prior value remains in the hash chain instead of being silently erased. */
export function recordHumanCreativeAnswer(input: {
  tenantId: unknown;
  taskId: unknown;
  domain: 'media' | 'fabrication';
  field: HumanCreativeField;
  value: unknown;
}): HumanCreativeIntakeRecord {
  const tenantId = required(input.tenantId, 'TENANT', 200);
  const taskId = required(input.taskId, 'TASK', 240);
  if (!FIELDS.has(input.field)) throw new Error('HUMAN_CREATIVE_FIELD_INVALID');
  const value = required(input.value, 'ANSWER');
  const prior = getHumanCreativeIntake(tenantId, taskId);
  if (prior && prior.domain !== input.domain) throw new Error('HUMAN_CREATIVE_DOMAIN_IMMUTABLE');
  const timestamp = new Date().toISOString();
  const revision = (prior?.revision ?? 0) + 1;
  const previousDigest = prior?.chainHead ?? GENESIS_HASH;
  const payload = { tenantId, taskId, domain: input.domain, revision, field: input.field, value, source: 'OPERATOR_RESPONSE', createdAt: timestamp };
  const entry: HumanCreativeAnswerRevision = {
    revision,
    field: input.field,
    value,
    source: 'OPERATOR_RESPONSE',
    createdAt: timestamp,
    previousDigest,
    digest: chainedHash(previousDigest, payload),
  };
  const answers = { ...(prior?.answers ?? {}), [input.field]: value };
  let compiledDirection: HumanCreativeDirection | null = null;
  try { compiledDirection = compileHumanCreativeDirection(answers, input.domain); } catch { /* incomplete until every human field is present */ }
  return persist({
    schemaVersion: 'solomon-human-creative-intake-v1',
    tenantId,
    taskId,
    domain: input.domain,
    answers,
    revisions: [...(prior?.revisions ?? []), entry],
    revision,
    chainHead: entry.digest,
    compiledDirection,
    createdAt: prior?.createdAt ?? timestamp,
    updatedAt: timestamp,
  });
}

export function saveHumanCreativeAnswers(input: {
  tenantId: unknown;
  taskId: unknown;
  domain: 'media' | 'fabrication';
  answers: HumanCreativeAnswers;
}): HumanCreativeIntakeRecord {
  let record = getHumanCreativeIntake(input.tenantId, input.taskId);
  for (const field of FIELDS) {
    const value = input.answers[field];
    if (!String(value ?? '').trim()) continue;
    if (record?.answers[field] === String(value).trim()) continue;
    record = recordHumanCreativeAnswer({ ...input, field, value });
  }
  if (!record) throw new Error('HUMAN_CREATIVE_DIRECTION_INCOMPLETE');
  return record;
}

export function humanCreativeDirectionForTask(tenantId: unknown, taskId: unknown): HumanCreativeDirection | null {
  return getHumanCreativeIntake(tenantId, taskId)?.compiledDirection ?? null;
}

