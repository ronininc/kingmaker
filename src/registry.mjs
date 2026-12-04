// src/registry.mjs — the daemon registry.
//
// Declarative: one JSON (or plain-object) document lists every daemon.
// The registry's one hard structural rule is Robbie's accountability rule:
//
//   EXACTLY ONE DAEMON PER PIPELINE.
//
// validateRegistry() REFUSES a second daemon for a pipeline that already has
// one, and refuses a daemon id claimed by two pipelines. A daemon whose
// pipeline already has an owner can never be registered — not merged, not
// shadowed, refused.

import { readFileSync } from 'node:fs';
import { normalizeConditions, validateCondition } from './conditions.mjs';

export const REGISTRY_SCHEMA = 'kingmaker.box/registry/1';

export function validateDaemonEntry(entry, where = 'daemon') {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where}: a daemon entry is an object`);
  if (typeof entry.pipeline !== 'string' || !entry.pipeline) throw new Error(`${where}: a daemon entry names its pipeline`);
  if (typeof entry.daemon !== 'string' || !entry.daemon) throw new Error(`${where}: a daemon entry names its daemon`);
  const bg = entry.background;
  if (!bg || typeof bg !== 'object' || typeof bg.kind !== 'string' || !bg.kind || typeof bg.description !== 'string' || !bg.description) {
    throw new Error(`${where} (${entry.pipeline}): a daemon declares a background task descriptor { kind, description } — what it does while idle, under standing authority`);
  }
  if (entry.conditions !== undefined && !Array.isArray(entry.conditions)) throw new Error(`${where} (${entry.pipeline}): conditions is an array`);
  (entry.conditions ?? []).forEach((c, i) => validateCondition(c, `${where} (${entry.pipeline}) conditions[${i}]`));
  return entry;
}

/**
 * Validate a whole registry document. Returns a frozen, normalized copy in
 * which every entry's effective conditions include chat-summon (added by
 * normalizeConditions — see conditions.mjs).
 */
export function validateRegistry(doc) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.daemons)) throw new Error('a registry document is { schema, daemons: [...] }');
  if (doc.schema && doc.schema !== REGISTRY_SCHEMA) throw new Error(`unknown registry schema: ${doc.schema}`);
  const byPipeline = new Map();
  const byDaemon = new Map();
  const daemons = doc.daemons.map((entry, i) => {
    validateDaemonEntry(entry, `daemons[${i}]`);
    const priorPipeline = byPipeline.get(entry.pipeline);
    if (priorPipeline) {
      throw new Error(`registry refuses a second daemon for pipeline "${entry.pipeline}": already owned by daemon "${priorPipeline.daemon}", attempted "${entry.daemon}" — exactly one daemon per pipeline`);
    }
    const priorDaemon = byDaemon.get(entry.daemon);
    if (priorDaemon) {
      throw new Error(`registry refuses daemon "${entry.daemon}" for pipeline "${entry.pipeline}": that daemon already owns pipeline "${priorDaemon.pipeline}"`);
    }
    const frozen = Object.freeze({
      pipeline: entry.pipeline,
      daemon: entry.daemon,
      background: Object.freeze({ ...entry.background }),
      conditions: Object.freeze(normalizeConditions(entry.conditions ?? []).map((c) => Object.freeze({ ...c }))),
    });
    byPipeline.set(entry.pipeline, frozen);
    byDaemon.set(entry.daemon, frozen);
    return frozen;
  });
  return Object.freeze({ schema: REGISTRY_SCHEMA, daemons: Object.freeze(daemons) });
}

/** Load and validate a registry from a JSON file. */
export function loadRegistry(path) {
  return validateRegistry(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Return a new validated registry with one entry added — or throw the same
 * one-daemon-per-pipeline refusal validateRegistry throws. Used by the
 * register_daemon tool; the on-disk declarative file is never mutated.
 */
export function withDaemon(registry, entry) {
  return validateRegistry({ schema: REGISTRY_SCHEMA, daemons: [...registry.daemons, entry] });
}
