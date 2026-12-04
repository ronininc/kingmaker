// Canonical events -> the inbound protocol the harness speaks.
//
//   ResponsesEncoder  OpenAI Responses (Codex): SSE events or a response JSON
//   MessagesEncoder   Anthropic Messages (Claude Code)
//   ChatEncoder       OpenAI Chat Completions
//
// Each encoder is driven the same way: start(), handle(event) for every
// canonical event, then finish() (returns the JSON body when not streaming) or
// fail() when the upstream breaks after streaming began.

import { randomBytes } from "node:crypto";

import { customInputFromArguments } from "./tools.mjs";
import { sseFrame } from "./sse.mjs";

const hex = (bytes = 12) => randomBytes(bytes).toString("hex");

function usageOrZero(usage) {
  return {
    inputTokens: Number(usage?.inputTokens || 0),
    outputTokens: Number(usage?.outputTokens || 0),
    cachedInputTokens: Number(usage?.cachedInputTokens || 0),
    reasoningTokens: Number(usage?.reasoningTokens || 0),
  };
}

class BaseEncoder {
  constructor({ model, stream, write, toolNames, estimatedInputTokens = 0, includeUsage = false }) {
    this.model = model;
    this.stream = Boolean(stream);
    this.write = write || (() => {});
    this.toolNames = toolNames;
    this.estimatedInputTokens = estimatedInputTokens;
    this.includeUsage = includeUsage;
    this.usage = undefined;
    this.text = "";
  }

  native(name) {
    return this.toolNames ? this.toolNames.native(name) : { name };
  }

  handle(event) {
    switch (event.type) {
      case "text":
        this.text += event.text;
        return this.onText(event.text);
      case "tool_start":
        return this.onToolStart(event);
      case "tool_args":
        return this.onToolArgs(event);
      case "tool_end":
        return this.onToolEnd(event);
      case "usage":
        this.usage = event.usage;
        return undefined;
      default:
        return undefined;
    }
  }
}

// ------------------------------------------------------------- Responses

export class ResponsesEncoder extends BaseEncoder {
  constructor(options) {
    super(options);
    this.id = `resp_${hex()}`;
    this.created = Math.floor(Date.now() / 1000);
    this.seq = 0;
    this.output = [];
    this.message = undefined;
    this.tools = new Map();
  }

  emit(type, payload) {
    if (this.stream) this.write(sseFrame(type, { type, sequence_number: this.seq++, ...payload }));
  }

  response(status, extra = {}) {
    return {
      id: this.id,
      object: "response",
      created_at: this.created,
      status,
      model: this.model,
      output: this.output,
      parallel_tool_calls: true,
      tool_choice: "auto",
      tools: [],
      usage: null,
      error: null,
      incomplete_details: null,
      ...extra,
    };
  }

  start() {
    this.emit("response.created", { response: this.response("in_progress", { output: [] }) });
    this.emit("response.in_progress", { response: this.response("in_progress", { output: [] }) });
  }

  closeMessage() {
    const open = this.message;
    if (!open) return;
    this.message = undefined;
    const part = { type: "output_text", text: open.text, annotations: [] };
    this.emit("response.output_text.done", { item_id: open.item.id, output_index: open.index, content_index: 0, text: open.text, logprobs: [] });
    this.emit("response.content_part.done", { item_id: open.item.id, output_index: open.index, content_index: 0, part });
    open.item.status = "completed";
    open.item.content = [part];
    this.emit("response.output_item.done", { output_index: open.index, item: open.item });
  }

  onText(text) {
    if (!this.message) {
      const item = { id: `msg_${hex()}`, type: "message", status: "in_progress", role: "assistant", content: [] };
      const index = this.output.push(item) - 1;
      this.message = { item, index, text: "" };
      this.emit("response.output_item.added", { output_index: index, item: { ...item, content: [] } });
      this.emit("response.content_part.added", {
        item_id: item.id,
        output_index: index,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      });
    }
    this.message.text += text;
    this.emit("response.output_text.delta", { item_id: this.message.item.id, output_index: this.message.index, content_index: 0, delta: text, logprobs: [] });
  }

  onToolStart({ index, id, name }) {
    this.closeMessage();
    const native = this.native(name);
    const callId = id || `call_${hex(8)}`;
    const item = native.custom
      ? { id: `ctc_${hex()}`, type: "custom_tool_call", status: "in_progress", call_id: callId, name: native.name, input: "" }
      : {
          id: `fc_${hex()}`,
          type: "function_call",
          status: "in_progress",
          call_id: callId,
          name: native.name,
          ...(native.namespace ? { namespace: native.namespace } : {}),
          arguments: "",
        };
    const outputIndex = this.output.push(item) - 1;
    this.tools.set(index, { item, outputIndex, args: "", custom: native.custom, done: false });
    this.emit("response.output_item.added", { output_index: outputIndex, item: { ...item } });
  }

  onToolArgs({ index, delta }) {
    const tool = this.tools.get(index);
    if (!tool || tool.done) return;
    tool.args += delta;
    if (!tool.custom) {
      this.emit("response.function_call_arguments.delta", { item_id: tool.item.id, output_index: tool.outputIndex, delta });
    }
  }

  onToolEnd({ index }) {
    const tool = this.tools.get(index);
    if (!tool || tool.done) return;
    tool.done = true;
    tool.item.status = "completed";
    if (tool.custom) {
      tool.item.input = customInputFromArguments(tool.args);
    } else {
      tool.item.arguments = tool.args || "{}";
      this.emit("response.function_call_arguments.done", { item_id: tool.item.id, output_index: tool.outputIndex, arguments: tool.item.arguments });
    }
    this.emit("response.output_item.done", { output_index: tool.outputIndex, item: tool.item });
  }

  finish(stopReason = "end_turn") {
    this.closeMessage();
    for (const index of this.tools.keys()) this.onToolEnd({ index });
    const usage = usageOrZero(this.usage);
    const incomplete = stopReason === "max_tokens";
    const response = this.response(incomplete ? "incomplete" : "completed", {
      usage: {
        input_tokens: usage.inputTokens,
        input_tokens_details: { cached_tokens: usage.cachedInputTokens },
        output_tokens: usage.outputTokens,
        output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
        total_tokens: usage.inputTokens + usage.outputTokens,
      },
      ...(incomplete ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
    });
    this.emit(incomplete ? "response.incomplete" : "response.completed", { response });
    return response;
  }

  fail({ code = "server_error", message }) {
    this.closeMessage();
    const response = this.response("failed", { error: { code, message } });
    this.emit("response.failed", { response });
    return response;
  }
}

// ------------------------------------------------------------- Messages

export class MessagesEncoder extends BaseEncoder {
  constructor(options) {
    super(options);
    this.id = `msg_${hex()}`;
    this.blocks = [];
    this.openText = undefined;
    this.tools = new Map();
  }

  emit(type, payload) {
    if (this.stream) this.write(sseFrame(type, { type, ...payload }));
  }

  start() {
    this.emit("message_start", {
      message: {
        id: this.id,
        type: "message",
        role: "assistant",
        model: this.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: this.estimatedInputTokens, output_tokens: 1 },
      },
    });
    this.emit("ping", {});
  }

  closeText() {
    if (!this.openText) return;
    this.emit("content_block_stop", { index: this.openText.index });
    this.openText = undefined;
  }

  onText(text) {
    if (!this.openText) {
      const block = { type: "text", text: "" };
      const index = this.blocks.push(block) - 1;
      this.openText = { block, index };
      this.emit("content_block_start", { index, content_block: { type: "text", text: "" } });
    }
    this.openText.block.text += text;
    this.emit("content_block_delta", { index: this.openText.index, delta: { type: "text_delta", text } });
  }

  // Anthropic streams one block at a time; providers may interleave tool
  // arguments. Tool calls are therefore buffered and emitted whole.
  onToolStart({ index, id, name }) {
    this.tools.set(index, { id: id || `toolu_${hex(8)}`, name: this.native(name).name, args: "", done: false });
  }

  onToolArgs({ index, delta }) {
    const tool = this.tools.get(index);
    if (tool && !tool.done) tool.args += delta;
  }

  onToolEnd({ index }) {
    const tool = this.tools.get(index);
    if (!tool || tool.done) return;
    tool.done = true;
    this.closeText();
    let input;
    try {
      input = JSON.parse(tool.args || "{}");
    } catch {
      input = {};
    }
    const block = { type: "tool_use", id: tool.id, name: tool.name, input };
    const blockIndex = this.blocks.push(block) - 1;
    this.emit("content_block_start", { index: blockIndex, content_block: { type: "tool_use", id: tool.id, name: tool.name, input: {} } });
    this.emit("content_block_delta", { index: blockIndex, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    this.emit("content_block_stop", { index: blockIndex });
  }

  finish(stopReason = "end_turn") {
    for (const index of this.tools.keys()) this.onToolEnd({ index });
    this.closeText();
    const usage = usageOrZero(this.usage);
    const reason = ["end_turn", "tool_use", "max_tokens", "stop_sequence"].includes(stopReason) ? stopReason : "end_turn";
    this.emit("message_delta", {
      delta: { stop_reason: reason, stop_sequence: null },
      usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cache_read_input_tokens: usage.cachedInputTokens },
    });
    this.emit("message_stop", {});
    return {
      id: this.id,
      type: "message",
      role: "assistant",
      model: this.model,
      content: this.blocks,
      stop_reason: reason,
      stop_sequence: null,
      usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cache_read_input_tokens: usage.cachedInputTokens },
    };
  }

  fail({ type = "api_error", message }) {
    this.closeText();
    this.emit("error", { error: { type, message } });
    return { type: "error", error: { type, message } };
  }
}

// ------------------------------------------------------------- Chat

const CHAT_STOP = { end_turn: "stop", tool_use: "tool_calls", max_tokens: "length", stop_sequence: "stop", content_filter: "content_filter" };

export class ChatEncoder extends BaseEncoder {
  constructor(options) {
    super(options);
    this.id = `chatcmpl-${hex()}`;
    this.created = Math.floor(Date.now() / 1000);
    this.tools = new Map();
  }

  chunk(delta, finishReason = null, extra = {}) {
    if (!this.stream) return;
    this.write(
      sseFrame(undefined, {
        id: this.id,
        object: "chat.completion.chunk",
        created: this.created,
        model: this.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...extra,
      }),
    );
  }

  start() {
    this.chunk({ role: "assistant", content: "" });
  }

  onText(text) {
    this.chunk({ content: text });
  }

  onToolStart({ index, id, name }) {
    const ordinal = this.tools.size;
    const tool = { ordinal, id: id || `call_${hex(8)}`, name: this.native(name).name, args: "" };
    this.tools.set(index, tool);
    this.chunk({ tool_calls: [{ index: ordinal, id: tool.id, type: "function", function: { name: tool.name, arguments: "" } }] });
  }

  onToolArgs({ index, delta }) {
    const tool = this.tools.get(index);
    if (!tool) return;
    tool.args += delta;
    this.chunk({ tool_calls: [{ index: tool.ordinal, function: { arguments: delta } }] });
  }

  onToolEnd() {}

  finish(stopReason = "end_turn") {
    const usage = usageOrZero(this.usage);
    const finishReason = CHAT_STOP[stopReason] || "stop";
    const chatUsage = { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens };
    this.chunk({}, finishReason);
    if (this.stream && this.includeUsage) {
      this.write(sseFrame(undefined, { id: this.id, object: "chat.completion.chunk", created: this.created, model: this.model, choices: [], usage: chatUsage }));
    }
    if (this.stream) this.write("data: [DONE]\n\n");
    const calls = [...this.tools.values()];
    return {
      id: this.id,
      object: "chat.completion",
      created: this.created,
      model: this.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: this.text || (calls.length ? null : ""),
            ...(calls.length
              ? { tool_calls: calls.map((tool) => ({ id: tool.id, type: "function", function: { name: tool.name, arguments: tool.args || "{}" } })) }
              : {}),
          },
          finish_reason: finishReason,
        },
      ],
      usage: chatUsage,
    };
  }

  fail({ message }) {
    if (this.stream) {
      this.write(sseFrame(undefined, { error: { message, type: "server_error" } }));
      this.write("data: [DONE]\n\n");
    }
    return { error: { message, type: "server_error" } };
  }
}

export function encoderFor(inbound, options) {
  if (inbound === "responses") return new ResponsesEncoder(options);
  if (inbound === "messages") return new MessagesEncoder(options);
  return new ChatEncoder(options);
}

// Error bodies a harness understands when the router answers before any
// stream starts (governance deny, no provider, upstream failure).
export function errorBody(inbound, { status, code, message }) {
  if (inbound === "messages") {
    const type =
      status === 401 ? "authentication_error" : status === 403 ? "permission_error" : status === 404 ? "not_found_error" :
      status === 429 ? "rate_limit_error" : status === 400 ? "invalid_request_error" : status === 529 ? "overloaded_error" : "api_error";
    return { type: "error", error: { type, message } };
  }
  return { error: { message, type: code, code } };
}
