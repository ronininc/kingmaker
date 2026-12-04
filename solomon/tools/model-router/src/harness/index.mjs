// Harness plugins. A harness adapter connects one coding agent to the router
// through that agent's own configuration mechanism. New harnesses (another
// CLI, a Solomon engine family) register an object with this shape:
//
//   id           stable id used on the command line (`smr enable <id>`)
//   displayName  human name
//   inbound      the wire protocol it speaks: 'responses' | 'messages' | 'chat'
//   detect(ctx)            -> { installed, detail, enabled }
//   plan(ctx, opts)        -> { file, conflicts[], adds[] }   (dry run)
//   enable(ctx, opts)      -> { changed[], notes[] }          (snapshot first)
//   refresh(ctx)           -> { changed[], notes[] }          (new models, new port)
//   disable(ctx)           -> remove only what the router added
//   rollback(ctx, {force}) -> { exact, changed[], notes[] }   (pre-install bytes)
//   doctor(ctx)            -> [{ layer, status: PASS|WARN|FAIL|INFO, message }]
//
// ctx = { paths, env, port, capability, usableModels }

import { claudeCode } from "./claude-code.mjs";
import { codex } from "./codex.mjs";
import { solomonEngines } from "./solomon-engines.mjs";

const REQUIRED = ["id", "displayName", "inbound", "detect", "plan", "enable", "refresh", "disable", "rollback", "doctor"];
const harnesses = new Map();

export function registerHarness(adapter) {
  const missing = REQUIRED.filter((key) => adapter?.[key] === undefined);
  if (missing.length) throw new Error(`harness adapter is missing ${missing.join(", ")}`);
  if (!["responses", "messages", "chat"].includes(adapter.inbound)) throw new Error(`harness ${adapter.id}: unknown inbound protocol ${adapter.inbound}`);
  harnesses.set(adapter.id, adapter);
  return adapter;
}

export function getHarness(id) {
  const adapter = harnesses.get(id);
  if (!adapter) throw new Error(`unknown harness "${id}" (known: ${[...harnesses.keys()].join(", ")})`);
  return adapter;
}

export function allHarnesses() {
  return [...harnesses.values()];
}

registerHarness(codex);
registerHarness(claudeCode);
registerHarness(solomonEngines);
