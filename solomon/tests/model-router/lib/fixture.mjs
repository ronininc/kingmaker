// A complete, isolated router install for end-to-end suites: private HOME,
// SMR_HOME, CODEX_HOME and Claude config dir under one temp root; two mock
// providers (an OpenAI-compatible one and an Anthropic one) registered as local
// providers; sentinel credentials entered through the real hidden prompt over a
// pseudo-terminal; approvals given by typing the tap word at that terminal.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { startMockNative, startMockProvider } from "./mock-providers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, "../../..");
export const SMR = path.join(REPO, "tools/model-router/bin/smr");
const PTY = path.join(here, "pty_drive.py");

export function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function createFixture({ label = "smr-e2e", codexConfig = '# operator settings\nmodel = "gpt-5.5"\nmodel_reasoning_effort = "high"\n\n[mcp_servers.docs]\ncommand = "docs-server"\nargs = ["--stdio"]\n' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), `${label}-`));
  const dirs = {
    root,
    home: path.join(root, "home"),
    smr: path.join(root, "home", ".solomon", "model-router"),
    codex: path.join(root, "home", ".codex"),
    claude: path.join(root, "home", ".claude"),
    bin: path.join(root, "home", ".local", "bin"),
    transcripts: path.join(root, "transcripts"),
  };
  for (const dir of [dirs.home, dirs.codex, dirs.claude, dirs.bin, dirs.transcripts]) mkdirSync(dir, { recursive: true });
  if (codexConfig !== null) writeFileSync(path.join(dirs.codex, "config.toml"), codexConfig, { mode: 0o644 });

  const sentinel = {
    alpha: `sk-alpha-SENTINEL-${randomBytes(18).toString("hex")}`,
    beta: `sk-ant-beta-SENTINEL-${randomBytes(18).toString("hex")}`,
  };
  const passphrase = `pass-${randomBytes(12).toString("hex")}`;
  const alpha = await startMockProvider({ kind: "chat", expectedKey: sentinel.alpha, label: "alpha", models: ["m-chat", "m-chat-mini"] });
  const beta = await startMockProvider({ kind: "anthropic", expectedKey: sentinel.beta, label: "beta", models: ["m-claude"] });
  const native = await startMockNative();
  const port = await freePort();

  const env = {
    PATH: process.env.PATH,
    HOME: dirs.home,
    LANG: "C.UTF-8",
    SMR_HOME: dirs.smr,
    CODEX_HOME: dirs.codex,
    CLAUDE_CONFIG_DIR: dirs.claude,
    SMR_BIN_DIR: dirs.bin,
    SMR_PORT: String(port),
    SMR_KEK_BACKEND: "passphrase",
    SMR_NATIVE_OPENAI_BASE: `http://127.0.0.1:${native.port}/v1`,
    SMR_NATIVE_CHATGPT_BASE: `http://127.0.0.1:${native.port}/backend-api/codex`,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };

  mkdirSync(dirs.smr, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dirs.smr, "providers.local.json"),
    JSON.stringify({
      version: 1,
      providers: [
        {
          id: "alpha",
          displayName: "Alpha (mock OpenAI-compatible)",
          protocol: "openai-chat",
          baseUrl: `http://127.0.0.1:${alpha.port}/v1`,
          allowedHosts: ["127.0.0.1"],
          auth: { type: "api-key", inject: "bearer", prompt: "Alpha API key", pattern: "^sk-alpha-" },
          billing: "metered",
          discovery: "/models",
          models: [
            { id: "m-chat", displayName: "Alpha Chat", contextWindow: 128000, maxOutput: 8192, input: ["text"], tools: true, tags: ["coding", "fast"], priority: 2, pricing: { inputPerMTok: 1, outputPerMTok: 2 } },
            { id: "m-chat-mini", displayName: "Alpha Mini (9k window, for compaction tests)", contextWindow: 9000, maxOutput: 2048, input: ["text"], tools: true, tags: [], priority: 40 },
          ],
        },
        {
          id: "beta",
          displayName: "Beta (mock Anthropic)",
          protocol: "anthropic-messages",
          baseUrl: `http://127.0.0.1:${beta.port}/v1`,
          allowedHosts: ["127.0.0.1"],
          auth: { type: "api-key", inject: "x-api-key", prompt: "Beta API key", pattern: "^sk-ant-" },
          headers: { "anthropic-version": "2023-06-01" },
          billing: "metered",
          models: [
            { id: "m-claude", displayName: "Beta Claude", contextWindow: 200000, maxOutput: 8192, input: ["text", "image"], tools: true, tags: ["coding", "frontier"], priority: 1 },
          ],
        },
      ],
    }),
    { mode: 0o600 },
  );

  const transcriptFiles = [];

  function smr(args, { input, passphraseFd = false, allowFail = false, extraEnv = {} } = {}) {
    const stdio = passphraseFd ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"];
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SMR, ...args, ...(passphraseFd ? ["--passphrase-fd", "3"] : [])], { env: { ...env, ...extraEnv }, stdio });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      if (passphraseFd) child.stdio[3].end(`${passphrase}\n`);
      if (input !== undefined) child.stdin.end(input);
      else child.stdin.end();
      child.on("close", (code) => {
        const result = { code, stdout, stderr };
        if (code !== 0 && !allowFail) reject(Object.assign(new Error(`smr ${args.join(" ")} exited ${code}\n${stdout}\n${stderr}`), result));
        else resolve(result);
      });
    });
  }

  function pty(args, steps, { timeout = 60 } = {}) {
    const transcript = path.join(dirs.transcripts, `pty-${transcriptFiles.length}.bin`);
    transcriptFiles.push(transcript);
    let output;
    try {
      output = execFileSync("python3", [PTY, "-"], {
        encoding: "utf8",
        timeout: (timeout + 10) * 1000,
        input: JSON.stringify({ argv: [process.execPath, SMR, ...args], env, timeout, steps, transcript }),
      });
    } catch (error) {
      output = error.stdout;
    }
    const status = JSON.parse(String(output).trim().split("\n").at(-1));
    return { ...status, transcript: readFileSync(transcript, "utf8") };
  }

  async function bootstrap({ approve = ["alpha", "beta"], keys = ["alpha", "beta"] } = {}) {
    await smr(["init"], { passphraseFd: true });
    for (const id of approve) {
      const run = pty(["provider", "approve", id], [
        { expect: "Vault passphrase", send: `${passphrase}\n` },
        { expect: `Type ${id} to approve`, send: `${id}\n` },
      ]);
      if (run.code !== 0) throw new Error(`approve ${id} failed:\n${run.transcript}`);
    }
    for (const id of keys) {
      const run = pty(["key", "set", id], [
        { expect: "Vault passphrase", send: `${passphrase}\n` },
        { expect: "input hidden\\): ", send: `${sentinel[id]}\n` },
        { expect: `Type ${id} to approve`, send: `${id}\n` },
      ]);
      if (run.code !== 0) throw new Error(`key set ${id} failed:\n${run.transcript}`);
    }
  }

  async function capability() {
    return readFileSync(path.join(dirs.smr, "caller-capability"), "utf8").trim();
  }

  async function base() {
    return `http://127.0.0.1:${port}/smr/${await capability()}`;
  }

  async function cleanup() {
    await smr(["stop"], { allowFail: true });
    await Promise.all([alpha.close(), beta.close(), native.close()]);
    if (!process.env.SMR_KEEP_TEST_DIRS) rmSync(root, { recursive: true, force: true });
  }

  return { dirs, env, port, sentinel, passphrase, mocks: { alpha, beta, native }, smr, pty, bootstrap, capability, base, transcriptFiles, cleanup, exists: existsSync };
}

export function reporter(suite) {
  const results = [];
  return {
    async step(name, fn) {
      const started = Date.now();
      try {
        const detail = await fn();
        results.push({ name, ok: true });
        console.log(`PASS ${name} (${Date.now() - started}ms)${detail ? ` — ${detail}` : ""}`);
      } catch (error) {
        results.push({ name, ok: false });
        console.log(`FAIL ${name}\n     ${String(error.stack || error).split("\n").slice(0, 20).join("\n     ")}`);
      }
    },
    skip(name, reason) {
      results.push({ name, ok: true, skipped: true });
      console.log(`SKIP ${name} — ${reason}`);
    },
    finish() {
      const failed = results.filter((result) => !result.ok);
      const skipped = results.filter((result) => result.skipped).length;
      console.log(`\n${suite}: ${results.length - failed.length - skipped} passed, ${failed.length} failed, ${skipped} skipped`);
      return failed.length ? 1 : 0;
    },
  };
}

// Async child run (the mock providers live in this process, so a synchronous
// spawn would block them and hang the harness under test).
export function run(command, args, { env, cwd, timeoutMs = 120_000, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdin.end(input ?? "");
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut: signal === "SIGKILL" });
    });
  });
}
