// Where the Solomon Model Router keeps its state, and where the harnesses it
// integrates with keep theirs. Every path can be redirected by environment so
// tests (and a second install) never touch the operator's real home.

import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const SHIPPED_REGISTRY = path.join(PACKAGE_ROOT, "config", "providers.json");
export const SHIPPED_POLICY = path.join(PACKAGE_ROOT, "config", "routing-policy.json");

export const DEFAULT_PORT = 4610;
export const ROUTE_PREFIX = "/smr";

export function smrHome(env = process.env) {
  return env.SMR_HOME
    ? path.resolve(env.SMR_HOME)
    : path.join(os.homedir(), ".solomon", "model-router");
}

export function codexHome(env = process.env) {
  return env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(os.homedir(), ".codex");
}

export function claudeHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR
    ? path.resolve(env.CLAUDE_CONFIG_DIR)
    : path.join(os.homedir(), ".claude");
}

export function userBinDir(env = process.env) {
  return env.SMR_BIN_DIR ? path.resolve(env.SMR_BIN_DIR) : path.join(os.homedir(), ".local", "bin");
}

export function statePaths(home = smrHome()) {
  const at = (name) => path.join(home, name);
  return {
    home,
    vault: at("vault.json"),
    audit: at("audit.jsonl"),
    auditLock: at("audit.lock"),
    approvals: at("approvals.json"),
    batchUsage: at("batch-usage.json"),
    runs: at("runs"),
    twins: at("twins"),
    bench: at("bench"),
    budgets: at("budgets.json"),
    usage: at("usage.json"),
    cooldowns: at("cooldowns.json"),
    settings: at("settings.json"),
    policy: at("routing-policy.json"),
    localProviders: at("providers.local.json"),
    discovered: at("models.discovered.json"),
    verified: at("models.verified.json"),
    callerCapability: at("caller-capability"),
    runtime: at("runtime.json"),
    pid: at("smr.pid"),
    log: at("router.log"),
    harness: at("harness"),
    backups: at("backups"),
  };
}
