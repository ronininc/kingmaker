// Codex (App + CLI) adapter. Uses Codex's own configuration mechanism, the way
// the original did: a marked root block in ~/.codex/config.toml setting
// `openai_base_url` (so routed models sit in the normal picker beside the
// native ones) and `model_catalog_json` (the merged catalog), plus an inert
// provider table and a `solomon` profile for running Codex with no OpenAI
// login at all. Everything else in the file is left alone.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, unlinkSync, renameSync } from "node:fs";
import path from "node:path";

import { appendAudit } from "../audit.mjs";
import { readJson, writePrivateFile, writePrivateJson } from "../fsx.mjs";
import { codexHome } from "../paths.mjs";
import { codexSlug } from "../registry.mjs";
import {
  fileSha256,
  hasBlock,
  removeBlock,
  renderBlock,
  restoreExact,
  rootKeyDefined,
  snapshotOnce,
  tableDefined,
} from "./managed-text.mjs";

const ROOT_BLOCK = "solomon-model-router-managed";
const PROVIDER_BLOCK = "solomon-model-router-provider-managed";
const PROVIDER_ID = "solomon-router";
const PROFILE = "solomon";

const PROFILE_HEADER = "# Managed by the Solomon Model Router. `smr rollback codex` removes this file.";

function files(ctx) {
  const config = path.join(codexHome(ctx.env), "config.toml");
  return {
    config,
    // Codex 0.160+ keeps profiles in <CODEX_HOME>/<name>.config.toml.
    profile: path.join(codexHome(ctx.env), `${PROFILE}.config.toml`),
    backup: `${config}.pre-solomon-router`,
    state: path.join(ctx.paths.harness, "codex.json"),
    catalog: path.join(ctx.paths.harness, "codex-catalog.json"),
  };
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

export function codexBaseUrl(ctx) {
  return `http://127.0.0.1:${ctx.port}/smr/${ctx.capability}/v1`;
}

function codexBinary(env, remembered) {
  const candidate = env.SMR_CODEX_BIN || remembered || "codex";
  const probe = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 20_000, env: { ...process.env, ...env } });
  return probe.error || probe.status !== 0 ? undefined : { path: candidate, version: String(probe.stdout).trim() };
}

// Native catalog: the account-aware cache Codex keeps after sign-in, else the
// catalog bundled in the installed binary.
function nativeCatalog(ctx) {
  const cache = readJson(path.join(codexHome(ctx.env), "models_cache.json"));
  if (Array.isArray(cache?.models) && cache.models.length && !cache.models.some((model) => String(model.slug).startsWith("smr/"))) {
    return { source: "models_cache.json", models: cache.models };
  }
  const binary = codexBinary(ctx.env, readJson(files(ctx).state)?.codexBin);
  if (!binary) throw new Error("FAIL_CLOSED: the codex binary was not found (set SMR_CODEX_BIN); it is needed to read the native model catalog");
  const result = spawnSync(binary.path, ["debug", "models", "--bundled"], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...ctx.env, CODEX_HOME: codexHome(ctx.env) },
  });
  if (result.status !== 0) throw new Error(`FAIL_CLOSED: \`codex debug models --bundled\` failed (${String(result.stderr).slice(0, 300)})`);
  const parsed = JSON.parse(result.stdout);
  if (!Array.isArray(parsed?.models) || !parsed.models.length) throw new Error("FAIL_CLOSED: codex returned an empty native catalog");
  return { source: `codex ${binary.version} --bundled`, models: parsed.models };
}

function pickTemplate(models) {
  return (
    models.find((model) => model.slug === "gpt-5.5") ||
    models.find((model) => !model.tool_mode && model.visibility === "list") ||
    models[0]
  );
}

function rewriteIdentity(text, displayName) {
  if (typeof text !== "string") return text;
  return text.replace(/based on GPT-[\w.\-]+/g, `based on ${displayName}, served through the Solomon Model Router`);
}

function routedEntry(template, { slug, displayName, description, contextWindow, input, priority }) {
  const entry = structuredClone(template);
  entry.slug = slug;
  entry.display_name = displayName;
  entry.description = description;
  entry.priority = priority;
  entry.visibility = "list";
  entry.supported_in_api = true;
  entry.upgrade = null;
  entry.availability_nux = null;
  entry.additional_speed_tiers = [];
  entry.service_tiers = [];
  entry.context_window = contextWindow;
  entry.max_context_window = contextWindow;
  entry.effective_context_window_percent = 90;
  entry.input_modalities = input.includes("image") ? ["text", "image"] : ["text"];
  // Hosted tool search only runs on OpenAI's servers; without it Codex sends
  // MCP tools directly, which a routed model can call.
  entry.supports_search_tool = false;
  entry.experimental_supported_tools = [];
  entry.use_responses_lite = false;
  entry.supports_reasoning_effort_updates = false;
  entry.comp_hash = `smr-${createHash("sha256").update(slug).digest("hex").slice(0, 10)}`;
  entry.base_instructions = rewriteIdentity(entry.base_instructions, displayName);
  if (entry.model_messages?.instructions_template) {
    entry.model_messages.instructions_template = rewriteIdentity(entry.model_messages.instructions_template, displayName);
  }
  return entry;
}

export function buildCodexCatalog(nativeModels, usable) {
  const template = pickTemplate(nativeModels);
  const lastNative = Math.max(0, ...nativeModels.map((model) => Number(model.priority) || 0));
  const autoWindow = Math.max(128_000, ...usable.map((model) => model.contextWindow));
  const routed = [
    routedEntry(template, {
      slug: "smr/auto",
      displayName: "Solomon Auto",
      description: "Solomon picks an approved model per task, with failover when a provider runs dry.",
      contextWindow: autoWindow,
      input: usable.some((model) => model.input.includes("image")) ? ["text", "image"] : ["text"],
      priority: lastNative + 1,
    }),
    ...usable.map((model, index) =>
      routedEntry(template, {
        slug: codexSlug(model),
        displayName: `${model.displayName} · Solomon`,
        description: `${model.displayName} via ${model.provider}, routed and audited by the Solomon Model Router.`,
        contextWindow: model.contextWindow,
        input: model.input,
        priority: lastNative + 2 + index,
      }),
    ),
  ];
  return { models: [...nativeModels, ...routed] };
}

function readText(target) {
  return existsSync(target) ? readFileSync(target, "utf8") : "";
}

function rootBody(ctx, catalogPath) {
  return `openai_base_url = ${tomlString(codexBaseUrl(ctx))}\nmodel_catalog_json = ${tomlString(catalogPath)}`;
}

function providerBody(ctx) {
  return [
    `[model_providers.${PROVIDER_ID}]`,
    'name = "Solomon Model Router"',
    `base_url = ${tomlString(codexBaseUrl(ctx))}`,
    'wire_api = "responses"',
  ].join("\n");
}

function profileBody() {
  return `${PROFILE_HEADER}\nmodel_provider = "${PROVIDER_ID}"\nmodel = "smr/auto"\n`;
}

function ownsProfile(target) {
  return existsSync(target) && readFileSync(target, "utf8").startsWith(PROFILE_HEADER);
}

function stripManaged(text) {
  let out = text;
  if (hasBlock(out, ROOT_BLOCK)) out = removeBlock(out, ROOT_BLOCK);
  if (hasBlock(out, PROVIDER_BLOCK)) out = removeBlock(out, PROVIDER_BLOCK);
  return out;
}

// Insert the root block at the very top (keys above the first [table] belong
// to the root table) and the provider block at the end.
export function renderManagedConfig(original, ctx, catalogPath) {
  const base = stripManaged(original).replace(/^\n+/, "");
  const root = renderBlock(ROOT_BLOCK, rootBody(ctx, catalogPath));
  const provider = renderBlock(PROVIDER_BLOCK, providerBody(ctx));
  const middle = base.trimEnd();
  return `${root}\n\n${middle ? `${middle}\n\n` : ""}${provider}\n`;
}

export function codexConflicts(original, profilePath) {
  const base = stripManaged(original);
  const conflicts = [];
  if (profilePath && existsSync(profilePath) && !ownsProfile(profilePath)) conflicts.push(`${profilePath} exists and is not managed by the router`);
  for (const key of ["openai_base_url", "model_catalog_json"]) {
    if (rootKeyDefined(base, key)) conflicts.push(`config.toml already sets ${key} outside the router's block`);
  }
  if (tableDefined(base, `model_providers.${PROVIDER_ID}`)) conflicts.push(`[model_providers.${PROVIDER_ID}] already exists`);
  if (tableDefined(base, `profiles.${PROFILE}`)) conflicts.push(`[profiles.${PROFILE}] already exists`);
  return conflicts;
}

export const codex = {
  id: "codex",
  displayName: "Codex (App + CLI)",
  inbound: "responses",

  detect(ctx) {
    const f = files(ctx);
    const binary = codexBinary(ctx.env);
    return {
      installed: Boolean(binary) || existsSync(path.dirname(f.config)),
      detail: binary ? binary.version : existsSync(f.config) ? "config found, binary not on PATH" : "not found",
      enabled: existsSync(f.state) && hasBlock(readText(f.config), ROOT_BLOCK),
    };
  },

  plan(ctx) {
    const f = files(ctx);
    const original = readText(f.config);
    return {
      file: f.config,
      backup: f.backup,
      conflicts: codexConflicts(original, f.profile),
      adds: [`root block ${ROOT_BLOCK} (openai_base_url, model_catalog_json)`, `[model_providers.${PROVIDER_ID}]`, `${f.profile}`],
    };
  },

  enable(ctx) {
    const f = files(ctx);
    const original = readText(f.config);
    const conflicts = codexConflicts(original, f.profile);
    if (conflicts.length) throw new Error(`FAIL_CLOSED: refusing to edit ${f.config}:\n  ${conflicts.join("\n  ")}`);
    let state = readJson(f.state);
    if (!state) {
      const existedBefore = existsSync(f.config);
      snapshotOnce(f.config, f.backup);
      state = {
        harness: "codex",
        configPath: f.config,
        backupPath: f.backup,
        existedBefore,
        preSha256: fileSha256(f.config),
        preMode: existedBefore ? statSync(f.config).mode & 0o777 : null,
        installedAt: new Date().toISOString(),
      };
    }
    const native = nativeCatalog(ctx);
    const catalog = buildCodexCatalog(native.models, ctx.usableModels);
    writePrivateJson(f.catalog, catalog);
    const before = fileSha256(f.config);
    writePrivateFile(f.config, renderManagedConfig(original, ctx, f.catalog));
    writePrivateFile(f.profile, profileBody());
    state = { ...state, codexBin: ctx.env.SMR_CODEX_BIN || state.codexBin, catalogPath: f.catalog, profilePath: f.profile, nativeSource: native.source, enabledAt: new Date().toISOString(), managedSha256: fileSha256(f.config) };
    writePrivateJson(f.state, state);
    appendAudit(ctx.paths, "harness.enabled", {
      harness: "codex",
      configSha256Before: before,
      configSha256After: state.managedSha256,
      preInstallSha256: state.preSha256,
      catalogRoutedModels: catalog.models.filter((model) => String(model.slug).startsWith("smr/")).map((model) => model.slug),
      nativeCatalogSource: native.source,
    });
    return {
      changed: [f.config, f.profile, f.catalog],
      notes: ["Fully quit and reopen Codex, then pick a model marked · Solomon (or Solomon Auto).", "Without an OpenAI login: codex --profile solomon"],
    };
  },

  refresh(ctx) {
    const f = files(ctx);
    if (!existsSync(f.state)) throw new Error("Codex is not enabled; run `smr enable codex`");
    const native = nativeCatalog(ctx);
    const catalog = buildCodexCatalog(native.models, ctx.usableModels);
    writePrivateJson(f.catalog, catalog);
    const text = readText(f.config);
    if (!text.includes(codexBaseUrl(ctx))) writePrivateFile(f.config, renderManagedConfig(text, ctx, f.catalog));
    return { changed: [f.catalog], notes: ["Codex reads its catalog at startup: fully quit and reopen it."] };
  },

  disable(ctx) {
    const f = files(ctx);
    const text = readText(f.config);
    if (!hasBlock(text, ROOT_BLOCK) && !hasBlock(text, PROVIDER_BLOCK)) return { changed: [], notes: ["Codex had no router blocks."] };
    writePrivateFile(f.config, stripManaged(text).replace(/^\n+/, "").replace(/\n{3,}$/, "\n"));
    if (existsSync(f.catalog)) unlinkSync(f.catalog);
    if (ownsProfile(f.profile)) unlinkSync(f.profile);
    appendAudit(ctx.paths, "harness.disabled", { harness: "codex", configSha256After: fileSha256(f.config) });
    return { changed: [f.config], notes: ["Managed blocks removed; the rest of config.toml is untouched."] };
  },

  rollback(ctx, { force = false } = {}) {
    const f = files(ctx);
    const state = readJson(f.state);
    if (!state) return { exact: true, changed: [], notes: ["Codex was never enabled by the router; nothing to roll back."] };
    const current = existsSync(f.config) ? readFileSync(f.config, "utf8") : null;
    const stripped = current === null ? null : stripManaged(current);
    const backupText = existsSync(f.backup) ? readFileSync(f.backup, "utf8") : null;
    const untouched =
      (!state.existedBefore && (stripped === null || stripped.trim() === "")) ||
      (state.existedBefore && backupText !== null && stripped !== null && stripped.replace(/^\n+/, "").trimEnd() === backupText.replace(/^\n+/, "").trimEnd());
    let exact = false;
    const notes = [];
    if (untouched || force) {
      if (!untouched && current !== null) {
        const keep = `${f.config}.pre-rollback-${Date.now()}`;
        renameSync(f.config, keep);
        notes.push(`your later edits were saved to ${keep}`);
      }
      const result = restoreExact({ target: f.config, backupPath: f.backup, existedBefore: state.existedBefore, preSha256: state.preSha256, preMode: state.preMode });
      exact = result.sha256 === state.preSha256;
      if (!exact) throw new Error("FAIL_CLOSED: restore did not reproduce the pre-install bytes");
      if (existsSync(f.backup)) unlinkSync(f.backup);
    } else {
      writePrivateFile(f.config, stripped.replace(/^\n+/, ""), { mode: state.preMode ?? 0o600 });
      notes.push("config.toml was edited after install: removed only the router's blocks and kept your edits (use --force to restore the pre-install snapshot exactly).");
    }
    if (existsSync(f.catalog)) unlinkSync(f.catalog);
    if (ownsProfile(f.profile)) unlinkSync(f.profile);
    unlinkSync(f.state);
    appendAudit(ctx.paths, "harness.rolled_back", { harness: "codex", exact, preInstallSha256: state.preSha256, sha256After: fileSha256(f.config) });
    return { exact, changed: [f.config], notes };
  },

  doctor(ctx) {
    const f = files(ctx);
    const checks = [];
    const state = readJson(f.state);
    if (!state) return [{ layer: "harness:codex", status: "INFO", message: "not enabled" }];
    const text = readText(f.config);
    checks.push(
      hasBlock(text, ROOT_BLOCK) && hasBlock(text, PROVIDER_BLOCK)
        ? { layer: "harness:codex", status: "PASS", message: `managed blocks present in ${f.config}` }
        : { layer: "harness:codex", status: "FAIL", message: "managed blocks missing; run `smr enable codex`" },
    );
    checks.push(
      text.includes(`openai_base_url = ${tomlString(codexBaseUrl(ctx))}`)
        ? { layer: "harness:codex", status: "PASS", message: "openai_base_url points at this router (capability redacted)" }
        : { layer: "harness:codex", status: "FAIL", message: "openai_base_url is stale (port or caller key changed); run `smr enable codex`" },
    );
    checks.push(
      ownsProfile(f.profile)
        ? { layer: "harness:codex", status: "PASS", message: `no-login profile ${f.profile} (codex --profile solomon)` }
        : { layer: "harness:codex", status: "WARN", message: "the solomon profile file is missing; run `smr enable codex`" },
    );
    const rootCount = text.split("\n").filter((line) => /^\s*openai_base_url\s*=/.test(line)).length;
    if (rootCount > 1) checks.push({ layer: "harness:codex", status: "FAIL", message: `openai_base_url is set ${rootCount} times` });
    const catalog = readJson(f.catalog);
    const routed = new Set((catalog?.models || []).map((model) => model.slug).filter((slug) => String(slug).startsWith("smr/")));
    const missing = ctx.usableModels.map(codexSlug).filter((slug) => !routed.has(slug));
    const stale = [...routed].filter((slug) => slug !== "smr/auto" && !ctx.usableModels.some((model) => codexSlug(model) === slug));
    if (!catalog) checks.push({ layer: "harness:codex", status: "FAIL", message: "catalog file missing or unreadable" });
    else if (missing.length || stale.length) {
      checks.push({ layer: "harness:codex", status: "WARN", message: `catalog out of date (missing ${missing.join(", ") || "none"}; no longer usable ${stale.join(", ") || "none"}); run \`smr harness refresh codex\`` });
    } else checks.push({ layer: "harness:codex", status: "PASS", message: `catalog lists smr/auto + ${routed.size - 1} routed models beside ${catalog.models.length - routed.size} native` });
    checks.push(
      !state.existedBefore || existsSync(f.backup)
        ? { layer: "rollback:codex", status: "PASS", message: state.existedBefore ? `pre-install snapshot ${f.backup} (sha256 ${state.preSha256.slice(0, 12)}…)` : "config did not exist before install; rollback removes it" }
        : { layer: "rollback:codex", status: "FAIL", message: "pre-install snapshot is missing" },
    );
    return checks;
  },
};
