// Live compatibility check for one routed model, run through the installed
// router exactly as Codex and Claude Code would reach it. A model is offered to
// any harness only after every check passes here. It spends real provider
// quota, so the CLI requires both --live and --yes.
//
// Per inbound protocol (Responses for Codex, Messages for Claude Code):
//   basic        non-streaming reply contains a random marker
//   streaming    streamed reply reassembles to the marker
//   tool-call    the model calls a probe tool with the requested argument
//   tool-result  the model reads a tool result back from history

import { randomBytes } from "node:crypto";

import { parseSSE } from "./translate/sse.mjs";
import { CLAUDE_PREFIX, CODEX_PREFIX } from "./registry.mjs";

const PROBE_TOOL = {
  name: "smr_probe",
  description: "Records a probe value. Call it when asked.",
  schema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
};

async function post(baseUrl, path, body, { stream = false } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-smr-verification": "1", "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (!stream || !response.ok) {
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: response.status, json };
  }
  const events = [];
  for await (const event of parseSSE(response.body)) {
    try {
      events.push({ event: event.event, data: JSON.parse(event.data) });
    } catch {
      // [DONE] and keep-alives.
    }
  }
  return { status: response.status, events };
}

const responses = {
  model: (slug) => `${CODEX_PREFIX}${slug}`,
  async basic(base, model, marker) {
    const { status, json } = await post(base, "/responses", { model, input: `Reply with exactly this text and nothing else: ${marker}`, stream: false });
    const text = (json.output || []).flatMap((item) => item.content || []).map((part) => part.text || "").join("");
    return { ok: status === 200 && text.includes(marker), detail: status === 200 ? text.slice(0, 80) : JSON.stringify(json).slice(0, 200) };
  },
  async streaming(base, model, marker) {
    const { status, events, json } = await post(base, "/responses", { model, input: `Reply with exactly this text and nothing else: ${marker}`, stream: true }, { stream: true });
    if (status !== 200) return { ok: false, detail: JSON.stringify(json).slice(0, 200) };
    const text = events.filter((e) => e.data.type === "response.output_text.delta").map((e) => e.data.delta).join("");
    const completed = events.some((e) => e.data.type === "response.completed");
    return { ok: completed && text.includes(marker), detail: `${events.length} events` };
  },
  async toolCall(base, model, marker) {
    const { status, json } = await post(base, "/responses", {
      model,
      input: `Call the smr_probe tool with value "${marker}".`,
      tools: [{ type: "function", name: PROBE_TOOL.name, description: PROBE_TOOL.description, parameters: PROBE_TOOL.schema }],
      tool_choice: "required",
    });
    const call = (json.output || []).find((item) => item.type === "function_call");
    let value;
    try {
      value = JSON.parse(call?.arguments || "{}").value;
    } catch {
      value = undefined;
    }
    return { ok: status === 200 && call?.name === PROBE_TOOL.name && value === marker, detail: call ? `${call.name}(${call.arguments})` : JSON.stringify(json).slice(0, 200) };
  },
  async toolResult(base, model, marker) {
    const { status, json } = await post(base, "/responses", {
      model,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Call smr_probe, then tell me the word it returns." }] },
        { type: "function_call", call_id: "call_probe1", name: PROBE_TOOL.name, arguments: '{"value":"x"}' },
        { type: "function_call_output", call_id: "call_probe1", output: `The word is ${marker}.` },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Reply with only the word the tool returned." }] },
      ],
      tools: [{ type: "function", name: PROBE_TOOL.name, description: PROBE_TOOL.description, parameters: PROBE_TOOL.schema }],
    });
    const text = (json.output || []).flatMap((item) => item.content || []).map((part) => part.text || "").join("");
    return { ok: status === 200 && text.includes(marker), detail: text.slice(0, 80) || JSON.stringify(json).slice(0, 200) };
  },
};

const messages = {
  model: (slug) => `${CLAUDE_PREFIX}${slug}`,
  async basic(base, model, marker) {
    const { status, json } = await post(base, "/messages", { model, max_tokens: 64, messages: [{ role: "user", content: `Reply with exactly this text and nothing else: ${marker}` }] });
    const text = (json.content || []).map((block) => block.text || "").join("");
    return { ok: status === 200 && text.includes(marker), detail: status === 200 ? text.slice(0, 80) : JSON.stringify(json).slice(0, 200) };
  },
  async streaming(base, model, marker) {
    const { status, events, json } = await post(base, "/messages", { model, max_tokens: 64, stream: true, messages: [{ role: "user", content: `Reply with exactly this text and nothing else: ${marker}` }] }, { stream: true });
    if (status !== 200) return { ok: false, detail: JSON.stringify(json).slice(0, 200) };
    const text = events.filter((e) => e.data.type === "content_block_delta" && e.data.delta?.type === "text_delta").map((e) => e.data.delta.text).join("");
    const stopped = events.some((e) => e.data.type === "message_stop");
    return { ok: stopped && text.includes(marker), detail: `${events.length} events` };
  },
  async toolCall(base, model, marker) {
    const { status, json } = await post(base, "/messages", {
      model,
      max_tokens: 256,
      tools: [{ name: PROBE_TOOL.name, description: PROBE_TOOL.description, input_schema: PROBE_TOOL.schema }],
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: `Call the smr_probe tool with value "${marker}".` }],
    });
    const call = (json.content || []).find((block) => block.type === "tool_use");
    return { ok: status === 200 && call?.name === PROBE_TOOL.name && call?.input?.value === marker, detail: call ? `${call.name}(${JSON.stringify(call.input)})` : JSON.stringify(json).slice(0, 200) };
  },
  async toolResult(base, model, marker) {
    const { status, json } = await post(base, "/messages", {
      model,
      max_tokens: 64,
      tools: [{ name: PROBE_TOOL.name, description: PROBE_TOOL.description, input_schema: PROBE_TOOL.schema }],
      messages: [
        { role: "user", content: "Call smr_probe, then tell me the word it returns." },
        { role: "assistant", content: [{ type: "tool_use", id: "toolu_probe1", name: PROBE_TOOL.name, input: { value: "x" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_probe1", content: `The word is ${marker}.` }, { type: "text", text: "Reply with only the word the tool returned." }] },
      ],
    });
    const text = (json.content || []).map((block) => block.text || "").join("");
    return { ok: status === 200 && text.includes(marker), detail: text.slice(0, 80) || JSON.stringify(json).slice(0, 200) };
  },
};

export async function runModelChecks({ baseUrl, slug }) {
  const results = {};
  for (const [surface, suite] of Object.entries({ responses, messages })) {
    const model = suite.model(slug);
    for (const check of ["basic", "streaming", "toolCall", "toolResult"]) {
      const marker = `SMR${randomBytes(4).toString("hex").toUpperCase()}`;
      const started = Date.now();
      let result;
      try {
        result = await suite[check](baseUrl, model, marker);
      } catch (error) {
        result = { ok: false, detail: error.message };
      }
      results[`${surface}.${check}`] = { ...result, ms: Date.now() - started };
    }
  }
  return { ok: Object.values(results).every((result) => result.ok), results };
}
