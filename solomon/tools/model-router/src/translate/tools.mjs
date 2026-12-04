// Tool identity across protocols.
//
// Codex names tools three ways: plain functions, "custom" freeform tools
// (apply_patch takes raw patch text, not JSON), and namespaced groups
// ({type:"namespace", name:"multi_agent_v1", tools:[...]}, called back as
// {name, namespace}). Providers only take flat function names matching
// ^[A-Za-z0-9_-]{1,64}$. ToolNames assigns each native identity one wire name
// and maps the provider's calls back to the identity the harness expects.

import { createHash } from "node:crypto";

const MAX = 64;

export function wireNameFor(name, namespace) {
  const full = namespace ? `${namespace}__${name}` : String(name);
  let wire = full.replace(/[^A-Za-z0-9_-]/g, "_");
  if (wire.length > MAX) {
    wire = `${wire.slice(0, MAX - 9)}_${createHash("sha256").update(full).digest("hex").slice(0, 8)}`;
  }
  return wire || "tool";
}

export class ToolNames {
  constructor() {
    this.byWire = new Map();
  }

  add({ name, namespace, custom = false }) {
    let wire = wireNameFor(name, namespace);
    let suffix = 2;
    while (this.byWire.has(wire)) {
      const existing = this.byWire.get(wire);
      if (existing.name === name && existing.namespace === namespace) return wire;
      wire = `${wireNameFor(name, namespace).slice(0, MAX - 3)}_${suffix++}`;
    }
    this.byWire.set(wire, { name, namespace, custom });
    return wire;
  }

  native(wire) {
    return this.byWire.get(wire) || { name: wire, namespace: undefined, custom: false };
  }
}

export const CUSTOM_TOOL_SCHEMA = Object.freeze({
  type: "object",
  properties: { input: { type: "string", description: "The complete raw input for this tool, exactly as it should be received." } },
  required: ["input"],
  additionalProperties: false,
});

// The model was given a custom tool as {input: string}; recover the raw text.
export function customInputFromArguments(argumentsText) {
  try {
    const parsed = JSON.parse(argumentsText || "{}");
    if (typeof parsed?.input === "string") return parsed.input;
    if (typeof parsed === "string") return parsed;
  } catch {
    // Some models answer with the raw text instead of JSON; pass it through.
  }
  return String(argumentsText || "");
}
