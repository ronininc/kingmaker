// Solomon's own engines (and any OpenAI Chat Completions client): a private env
// file naming the router's chat endpoint. Engines that read it send
// `model: "smr/auto"` and get the same governed, audited, failover routing as
// Codex and Claude Code. The file holds the local caller capability (a
// loopback-only key), never a provider credential.

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";

import { appendAudit } from "../audit.mjs";
import { writePrivateFile } from "../fsx.mjs";

function file(ctx) {
  return path.join(ctx.paths.harness, "solomon-engines.env");
}

function render(ctx) {
  return `SMR_OPENAI_BASE_URL=http://127.0.0.1:${ctx.port}/smr/${ctx.capability}/v1\nSMR_DEFAULT_MODEL=smr/auto\n`;
}

export const solomonEngines = {
  id: "solomon-engines",
  displayName: "Solomon engines (OpenAI Chat Completions)",
  inbound: "chat",
  detect(ctx) {
    return { installed: true, detail: "built in", enabled: existsSync(file(ctx)) };
  },
  plan(ctx) {
    return { file: file(ctx), conflicts: [], adds: ["SMR_OPENAI_BASE_URL", "SMR_DEFAULT_MODEL"] };
  },
  enable(ctx) {
    writePrivateFile(file(ctx), render(ctx));
    appendAudit(ctx.paths, "harness.enabled", { harness: "solomon-engines", file: file(ctx) });
    return { changed: [file(ctx)], notes: ["Engines load SMR_OPENAI_BASE_URL from this file and call /chat/completions with model smr/auto."] };
  },
  refresh(ctx) {
    return this.enable(ctx);
  },
  disable(ctx) {
    return this.rollback(ctx);
  },
  rollback(ctx) {
    if (!existsSync(file(ctx))) return { exact: true, changed: [], notes: ["Solomon engines were never enabled by the router; nothing to roll back."] };
    unlinkSync(file(ctx));
    appendAudit(ctx.paths, "harness.rolled_back", { harness: "solomon-engines", exact: true });
    return { exact: true, changed: [file(ctx)], notes: [] };
  },
  doctor(ctx) {
    if (!existsSync(file(ctx))) return [{ layer: "harness:solomon-engines", status: "INFO", message: "not enabled" }];
    return readFileSync(file(ctx), "utf8") === render(ctx)
      ? [{ layer: "harness:solomon-engines", status: "PASS", message: "env file points at this router" }]
      : [{ layer: "harness:solomon-engines", status: "FAIL", message: "env file is stale; run `smr enable solomon-engines`" }];
  },
};
