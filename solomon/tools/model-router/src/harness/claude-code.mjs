// Claude Code adapter. Two modes, both Claude Code's own mechanisms:
//
//   launcher (default)  a `solomon-claude` command that starts Claude Code with
//                       the gateway environment for that process only. The
//                       operator's normal `claude`, its login and its
//                       settings are untouched.
//   settings            the same variables written into the `env` block of
//                       ~/.claude/settings.json, so every Claude Code session
//                       uses the router. The pre-install bytes are snapshotted
//                       and rollback restores them exactly.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

import { appendAudit } from "../audit.mjs";
import { readJson, writePrivateFile, writePrivateJson } from "../fsx.mjs";
import { PACKAGE_ROOT, claudeHome, userBinDir } from "../paths.mjs";
import { claudeRouterVariables, claudeTierVariables, CLAUDE_AUTO } from "./claude-env.mjs";
import { fileSha256, restoreExact, snapshotOnce } from "./managed-text.mjs";

function files(ctx) {
  const settings = path.join(claudeHome(ctx.env), "settings.json");
  const windows = process.platform === "win32";
  return {
    launcher: path.join(userBinDir(ctx.env), windows ? "solomon-claude.cmd" : "solomon-claude"),
    settings,
    backup: `${settings}.pre-solomon-router`,
    state: path.join(ctx.paths.harness, "claude-code.json"),
  };
}

function launcherScript(ctx) {
  const node = process.execPath;
  const entry = path.join(PACKAGE_ROOT, "src", "claude-launcher.mjs");
  if (process.platform === "win32") {
    return `@echo off\r\nrem Solomon Model Router launcher for Claude Code (managed by smr; holds no secret)\r\n"${node}" "${entry}" --home "${ctx.paths.home}" %*\r\n`;
  }
  const q = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n# Solomon Model Router launcher for Claude Code (managed by smr; holds no secret)\nexec ${q(node)} ${q(entry)} --home ${q(ctx.paths.home)} "$@"\n`;
}

function claudeBinary(env) {
  const command = env.SMR_CLAUDE_BIN || "claude";
  const probe = spawnSync(command, ["--version"], { encoding: "utf8", timeout: 20_000 });
  return probe.error || probe.status !== 0 ? undefined : String(probe.stdout).trim();
}

export const claudeCode = {
  id: "claude-code",
  displayName: "Claude Code",
  inbound: "messages",

  detect(ctx) {
    const f = files(ctx);
    const version = claudeBinary(ctx.env);
    const state = readJson(f.state);
    return { installed: Boolean(version), detail: version || "claude not on PATH", enabled: Boolean(state), mode: state?.mode };
  },

  plan(ctx, { mode = "launcher" } = {}) {
    const f = files(ctx);
    return mode === "settings"
      ? { file: f.settings, backup: f.backup, conflicts: [], adds: Object.keys(claudeRouterVariables(ctx)).map((key) => `env.${key}`) }
      : { file: f.launcher, conflicts: existsSync(f.launcher) && !readJson(f.state) ? [`${f.launcher} exists and is not managed by smr`] : [], adds: ["solomon-claude launcher"] };
  },

  enable(ctx, { mode = "launcher" } = {}) {
    const f = files(ctx);
    const previous = readJson(f.state);
    if (previous && previous.mode !== mode) throw new Error(`Claude Code is already enabled in ${previous.mode} mode; run \`smr rollback claude-code\` first`);
    if (mode === "launcher") {
      if (existsSync(f.launcher) && !previous) throw new Error(`FAIL_CLOSED: ${f.launcher} exists and is not managed by smr; refusing to overwrite it`);
      writePrivateFile(f.launcher, launcherScript(ctx), { mode: 0o700 });
      if (process.platform !== "win32") chmodSync(f.launcher, 0o700);
      writePrivateJson(f.state, { harness: "claude-code", mode, launcherPath: f.launcher, enabledAt: new Date().toISOString(), installedAt: previous?.installedAt || new Date().toISOString() });
      appendAudit(ctx.paths, "harness.enabled", { harness: "claude-code", mode, launcher: f.launcher });
      return { changed: [f.launcher], notes: [`Run \`solomon-claude\` (in ${path.dirname(f.launcher)}), then /model to pick a Solomon model or keep Auto.`] };
    }
    if (mode !== "settings") throw new Error(`unknown mode ${mode}`);
    const original = existsSync(f.settings) ? readFileSync(f.settings, "utf8") : null;
    let settings = {};
    if (original !== null) {
      try {
        settings = JSON.parse(original);
      } catch {
        throw new Error(`FAIL_CLOSED: ${f.settings} is not valid JSON; refusing to edit it`);
      }
    }
    let state = previous;
    if (!state) {
      snapshotOnce(f.settings, f.backup);
      state = {
        harness: "claude-code",
        mode,
        settingsPath: f.settings,
        backupPath: f.backup,
        existedBefore: original !== null,
        preSha256: fileSha256(f.settings),
        preMode: original !== null ? statSync(f.settings).mode & 0o777 : null,
        previousEnv: {},
        installedAt: new Date().toISOString(),
      };
      for (const key of [...Object.keys(claudeRouterVariables(ctx)), ...Object.keys(claudeTierVariables()), "ANTHROPIC_MODEL"]) {
        if (settings.env && Object.hasOwn(settings.env, key)) state.previousEnv[key] = settings.env[key];
      }
    }
    settings.env = { ...(settings.env || {}), ...claudeRouterVariables(ctx), ...claudeTierVariables(), ANTHROPIC_MODEL: settings.env?.ANTHROPIC_MODEL?.startsWith?.("smr-anthropic/") ? settings.env.ANTHROPIC_MODEL : CLAUDE_AUTO };
    writePrivateFile(f.settings, `${JSON.stringify(settings, null, 2)}\n`);
    state.ownedKeys = [...Object.keys(claudeRouterVariables(ctx)), ...Object.keys(claudeTierVariables()), "ANTHROPIC_MODEL"];
    state.enabledAt = new Date().toISOString();
    writePrivateJson(f.state, state);
    appendAudit(ctx.paths, "harness.enabled", { harness: "claude-code", mode, configSha256After: fileSha256(f.settings), preInstallSha256: state.preSha256 });
    return { changed: [f.settings], notes: ["Every new Claude Code session now uses the router. Restart running sessions."] };
  },

  refresh(ctx) {
    const state = readJson(files(ctx).state);
    if (state?.mode === "settings") return this.enable(ctx, { mode: "settings" });
    return { changed: [], notes: ["The launcher reads the port and caller key at start; nothing to refresh."] };
  },

  disable(ctx) {
    return this.rollback(ctx, { force: false, disableOnly: true });
  },

  rollback(ctx, { force = false } = {}) {
    const f = files(ctx);
    const state = readJson(f.state);
    if (!state) return { exact: true, changed: [], notes: ["Claude Code was never enabled by the router; nothing to roll back."] };
    const notes = [];
    let exact = true;
    if (state.mode === "launcher") {
      if (existsSync(f.launcher)) unlinkSync(f.launcher);
    } else {
      const current = existsSync(f.settings) ? readFileSync(f.settings, "utf8") : null;
      let currentJson = {};
      try {
        currentJson = current === null ? {} : JSON.parse(current);
      } catch {
        currentJson = undefined;
      }
      const stripped = currentJson === undefined ? undefined : structuredClone(currentJson);
      if (stripped?.env) {
        for (const key of state.ownedKeys || []) {
          if (Object.hasOwn(state.previousEnv || {}, key)) stripped.env[key] = state.previousEnv[key];
          else delete stripped.env[key];
        }
        if (!Object.keys(stripped.env).length) delete stripped.env;
      }
      const backupJson = state.existedBefore && existsSync(f.backup) ? JSON.parse(readFileSync(f.backup, "utf8")) : {};
      const untouched = stripped !== undefined && JSON.stringify(stripped) === JSON.stringify(backupJson);
      if (untouched || force) {
        const result = restoreExact({ target: f.settings, backupPath: f.backup, existedBefore: state.existedBefore, preSha256: state.preSha256, preMode: state.preMode });
        exact = result.sha256 === state.preSha256;
        if (!exact) throw new Error("FAIL_CLOSED: restore did not reproduce the pre-install bytes");
        if (existsSync(f.backup)) unlinkSync(f.backup);
      } else {
        exact = false;
        writePrivateFile(f.settings, `${JSON.stringify(stripped, null, 2)}\n`, { mode: state.preMode ?? 0o600 });
        notes.push("settings.json changed after install: removed only the router's keys and kept your edits (use --force to restore the snapshot exactly).");
      }
    }
    unlinkSync(f.state);
    appendAudit(ctx.paths, "harness.rolled_back", { harness: "claude-code", mode: state.mode, exact, preInstallSha256: state.preSha256 || null });
    return { exact, changed: [state.mode === "launcher" ? f.launcher : f.settings], notes };
  },

  doctor(ctx) {
    const f = files(ctx);
    const state = readJson(f.state);
    if (!state) return [{ layer: "harness:claude-code", status: "INFO", message: "not enabled" }];
    const checks = [];
    const version = claudeBinary(ctx.env);
    checks.push(version ? { layer: "harness:claude-code", status: "PASS", message: `claude ${version}` } : { layer: "harness:claude-code", status: "WARN", message: "claude not on PATH (set SMR_CLAUDE_BIN)" });
    if (state.mode === "launcher") {
      const ok = existsSync(f.launcher) && readFileSync(f.launcher, "utf8").includes("claude-launcher.mjs");
      checks.push(ok ? { layer: "harness:claude-code", status: "PASS", message: `launcher ${f.launcher}` } : { layer: "harness:claude-code", status: "FAIL", message: "launcher missing; run `smr enable claude-code`" });
    } else {
      const settings = readJson(f.settings, {});
      const expected = claudeRouterVariables(ctx);
      const stale = Object.entries(expected).filter(([key, value]) => settings.env?.[key] !== value).map(([key]) => key);
      checks.push(stale.length ? { layer: "harness:claude-code", status: "FAIL", message: `settings.json env out of date (${stale.join(", ")}); run \`smr enable claude-code --mode settings\`` } : { layer: "harness:claude-code", status: "PASS", message: "settings.json env points at this router" });
      checks.push(!state.existedBefore || existsSync(f.backup) ? { layer: "rollback:claude-code", status: "PASS", message: state.existedBefore ? `pre-install snapshot ${f.backup}` : "settings.json did not exist before; rollback removes it" } : { layer: "rollback:claude-code", status: "FAIL", message: "pre-install snapshot missing" });
    }
    return checks;
  },
};
