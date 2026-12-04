// Provider responses -> canonical events. Streaming and non-streaming bodies
// produce the same event sequence, so one encoder per inbound protocol serves
// both.
//
//   {type:'text', text}            {type:'reasoning', text}
//   {type:'tool_start', index, id, name}
//   {type:'tool_args', index, delta}
//   {type:'tool_end', index}
//   {type:'usage', usage:{inputTokens, outputTokens, cachedInputTokens, reasoningTokens, costUsd}}
//   {type:'finish', stopReason: 'end_turn'|'tool_use'|'max_tokens'|'stop_sequence'|'content_filter'}
//   {type:'error', message, errorType}

import { randomBytes } from "node:crypto";

const CHAT_FINISH = {
  stop: "end_turn",
  tool_calls: "tool_use",
  function_call: "tool_use",
  length: "max_tokens",
  content_filter: "content_filter",
};

function callId() {
  return `call_${randomBytes(9).toString("base64url")}`;
}

export function chatUsage(usage) {
  if (!usage) return undefined;
  const cost = Number(usage.cost ?? usage.total_cost);
  return {
    inputTokens: Number(usage.prompt_tokens || 0),
    outputTokens: Number(usage.completion_tokens || 0),
    cachedInputTokens: Number(usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0),
    reasoningTokens: Number(usage.completion_tokens_details?.reasoning_tokens || 0),
    ...(Number.isFinite(cost) ? { costUsd: cost } : {}),
  };
}

export async function* decodeChatStream(events) {
  const tools = new Map();
  let stopReason;
  let usage;
  let anyTool = false;
  for await (const { data } of events) {
    if (!data) continue;
    if (data.trim() === "[DONE]") break;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (chunk.error) {
      yield { type: "error", message: String(chunk.error.message || "provider error"), errorType: chunk.error.type || "api_error" };
      return;
    }
    const choice = chunk.choices?.[0];
    if (choice) {
      const delta = choice.delta || {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning) yield { type: "reasoning", text: reasoning };
      if (typeof delta.content === "string" && delta.content) yield { type: "text", text: delta.content };
      for (const call of delta.tool_calls || []) {
        const index = Number.isInteger(call.index) ? call.index : call.id ? tools.size : Math.max(0, tools.size - 1);
        let tool = tools.get(index);
        if (!tool) {
          tool = { id: call.id || callId(), name: "", started: false, pending: "" };
          tools.set(index, tool);
        }
        if (call.function?.name) tool.name += call.function.name;
        if (!tool.started && tool.name) {
          tool.started = true;
          anyTool = true;
          yield { type: "tool_start", index, id: tool.id, name: tool.name };
          if (tool.pending) yield { type: "tool_args", index, delta: tool.pending };
          tool.pending = "";
        }
        const args = call.function?.arguments;
        if (typeof args === "string" && args) {
          if (tool.started) yield { type: "tool_args", index, delta: args };
          else tool.pending += args;
        } else if (args && typeof args === "object") {
          const text = JSON.stringify(args);
          if (tool.started) yield { type: "tool_args", index, delta: text };
          else tool.pending += text;
        }
      }
      if (choice.finish_reason) stopReason = CHAT_FINISH[choice.finish_reason] || "end_turn";
    }
    if (chunk.usage) usage = chatUsage(chunk.usage);
  }
  for (const [index, tool] of tools) if (tool.started) yield { type: "tool_end", index };
  if (usage) yield { type: "usage", usage };
  yield { type: "finish", stopReason: anyTool && stopReason !== "max_tokens" ? "tool_use" : stopReason || "end_turn" };
}

export function decodeChatJson(json) {
  const events = [];
  const message = json.choices?.[0]?.message || {};
  const reasoning = message.reasoning_content ?? message.reasoning;
  if (typeof reasoning === "string" && reasoning) events.push({ type: "reasoning", text: reasoning });
  if (typeof message.content === "string" && message.content) events.push({ type: "text", text: message.content });
  (message.tool_calls || []).forEach((call, index) => {
    events.push({ type: "tool_start", index, id: call.id || callId(), name: call.function?.name || "tool" });
    const args = call.function?.arguments;
    events.push({ type: "tool_args", index, delta: typeof args === "string" ? args : JSON.stringify(args || {}) });
    events.push({ type: "tool_end", index });
  });
  const usage = chatUsage(json.usage);
  if (usage) events.push({ type: "usage", usage });
  const finish = CHAT_FINISH[json.choices?.[0]?.finish_reason] || "end_turn";
  events.push({ type: "finish", stopReason: message.tool_calls?.length && finish !== "max_tokens" ? "tool_use" : finish });
  return events;
}

// ------------------------------------------------------------- anthropic

export function anthropicUsage(usage = {}) {
  const cacheRead = Number(usage.cache_read_input_tokens || 0);
  const cacheWrite = Number(usage.cache_creation_input_tokens || 0);
  return {
    inputTokens: Number(usage.input_tokens || 0) + cacheRead + cacheWrite,
    outputTokens: Number(usage.output_tokens || 0),
    cachedInputTokens: cacheRead,
    reasoningTokens: 0,
  };
}

export async function* decodeAnthropicStream(events) {
  const blocks = new Map();
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 };
  let stopReason = "end_turn";
  for await (const { event, data } of events) {
    if (!data) continue;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      continue;
    }
    const type = payload.type || event;
    if (type === "message_start") {
      usage = anthropicUsage(payload.message?.usage);
    } else if (type === "content_block_start") {
      const block = payload.content_block || {};
      blocks.set(payload.index, block.type);
      if (block.type === "tool_use") yield { type: "tool_start", index: payload.index, id: block.id, name: block.name };
      if (block.type === "text" && block.text) yield { type: "text", text: block.text };
    } else if (type === "content_block_delta") {
      const delta = payload.delta || {};
      if (delta.type === "text_delta") yield { type: "text", text: delta.text || "" };
      else if (delta.type === "input_json_delta") yield { type: "tool_args", index: payload.index, delta: delta.partial_json || "" };
      else if (delta.type === "thinking_delta") yield { type: "reasoning", text: delta.thinking || "" };
    } else if (type === "content_block_stop") {
      if (blocks.get(payload.index) === "tool_use") yield { type: "tool_end", index: payload.index };
    } else if (type === "message_delta") {
      if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
      if (payload.usage) {
        const later = anthropicUsage({ ...payload.usage, input_tokens: payload.usage.input_tokens ?? 0 });
        usage.outputTokens = later.outputTokens || usage.outputTokens;
        if (payload.usage.input_tokens != null) usage.inputTokens = later.inputTokens;
      }
    } else if (type === "error") {
      yield { type: "error", message: String(payload.error?.message || "provider error"), errorType: payload.error?.type || "api_error" };
      return;
    } else if (type === "message_stop") {
      break;
    }
  }
  yield { type: "usage", usage };
  yield { type: "finish", stopReason: stopReason === "pause_turn" || stopReason === "refusal" ? "end_turn" : stopReason };
}

export function decodeAnthropicJson(json) {
  const events = [];
  (json.content || []).forEach((block, index) => {
    if (block.type === "text" && block.text) events.push({ type: "text", text: block.text });
    else if (block.type === "thinking") events.push({ type: "reasoning", text: block.thinking || "" });
    else if (block.type === "tool_use") {
      events.push({ type: "tool_start", index, id: block.id, name: block.name });
      events.push({ type: "tool_args", index, delta: JSON.stringify(block.input ?? {}) });
      events.push({ type: "tool_end", index });
    }
  });
  events.push({ type: "usage", usage: anthropicUsage(json.usage) });
  events.push({ type: "finish", stopReason: json.stop_reason || "end_turn" });
  return events;
}
