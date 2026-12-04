#!/usr/bin/env node
// solomon-claude: start Claude Code pointed at the running router. Only this
// process is redirected; the operator's normal `claude` and its login are
// untouched.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { claudeLaunchEnv } from "./harness/claude-env.mjs";
import { readJson } from "./fsx.mjs";
import { smrHome, statePaths } from "./paths.mjs";

const argv = process.argv.slice(2);
let home = smrHome();
if (argv[0] === "--home") {
  home = path.resolve(argv[1]);
  argv.splice(0, 2);
}
const paths = statePaths(home);
const runtime = readJson(paths.runtime);
if (!runtime?.port) {
  console.error("The Solomon Model Router is not running. Start it with: smr start");
  process.exit(1);
}
if (!existsSync(paths.callerCapability)) {
  console.error("The router has no caller key. Run: smr init");
  process.exit(1);
}
const capability = readFileSync(paths.callerCapability, "utf8").trim();
const command = process.env.SMR_CLAUDE_BIN || (process.platform === "win32" ? "claude.cmd" : "claude");
const child = spawn(command, argv, {
  env: claudeLaunchEnv({ port: runtime.port, capability, args: argv }),
  stdio: "inherit",
  shell: process.platform === "win32",
});
child.on("error", (error) => {
  console.error(`Could not start ${command}: ${error.message}. Install Claude Code or set SMR_CLAUDE_BIN.`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
