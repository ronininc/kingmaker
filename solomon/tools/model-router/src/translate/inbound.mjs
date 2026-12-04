// Inbound requests -> the router's canonical turn (IR).
//
//   OpenAI Responses       (Codex)                     responsesToIR
//   Anthropic Messages     (Claude Code)               messagesToIR
//   OpenAI Chat Completions (Solomon engines, others)  chatToIR
//
// IR = {
//   system, messages:[{role:'user'|'assistant', content:Part[]}],
//   tools:[{name, description, parameters}], toolNames, toolChoice,
//   maxOutputTokens, temperature, topP, stop, stream, reasoningEffort,
//   sessionKey, hints, dropped
// }
// Part = text | image | tool_call{id,name,arguments} | tool_result{callId,content,isError}

import { COMPACTION_INSTRUCTIONS, compactionSummaryText, decodeCompaction } from "./compaction.mjs";
import { CUSTOM_TOOL_SCHEMA, ToolNames, wireNameFor } from "./tools.mjs";

export function parseDataUrl(url) {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(url || ""));
  if (!match) return undefined;
  const mediaType = match[1] || "application/octet-stream";
  const data = match[2] ? match[3] : Buffer.from(decodeURIComponent(match[3]), "utf8").toString("base64");
  return { mediaType, data };
}

function imagePart(url) {
  const inline = parseDataUrl(url);
  return inline ? { type: "image", ...inline } : { type: "image", url: String(url) };
}

function blankIR() {
  return {
    system: "",
    messages: [],
    tools: [],
    toolNames: new ToolNames(),
    toolChoice: "auto",
    stream: false,
    hints: {},
    dropped: { tools: [], items: {} },
  };
}

function pushPart(ir, role, part) {
  const last = ir.messages[ir.messages.length - 1];
  if (last && last.role === role) last.content.push(part);
  else ir.messages.push({ role, content: [part] });
}

function countDropped(ir, kind) {
  ir.dropped.items[kind] = (ir.dropped.items[kind] || 0) + 1;
}

function textOf(parts) {
  return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

// ------------------------------------------------------------- Responses

function responsesContent(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  const parts = [];
  for (const part of content || []) {
    if (["input_text", "output_text", "text", "summary_text"].includes(part?.type)) parts.push({ type: "text", text: part.text || "" });
    else if (part?.type === "refusal") parts.push({ type: "text", text: part.refusal || "" });
    else if (part?.type === "input_image") parts.push(imagePart(part.image_url || part.url));
    else if (part?.type === "input_file") parts.push({ type: "text", text: `[file attachment omitted: ${part.filename || "file"}]` });
  }
  return parts;
}

function responsesOutput(output) {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const parts = responsesContent(output);
    return parts.length ? parts : "";
  }
  if (output && typeof output === "object") {
    if (typeof output.content === "string") return output.content;
    return JSON.stringify(output);
  }
  return String(output ?? "");
}

export function responsesToIR(body) {
  const ir = blankIR();
  const system = [];
  if (body.instructions) system.push(String(body.instructions));
  const callNames = new Map();

  for (const tool of body.tools || []) {
    if (tool?.type === "function") {
      const name = ir.toolNames.add({ name: tool.name });
      ir.tools.push({ name, description: tool.description || "", parameters: tool.parameters || { type: "object", properties: {} } });
    } else if (tool?.type === "custom") {
      const name = ir.toolNames.add({ name: tool.name, custom: true });
      const grammar = tool.format?.definition ? `\n\nInput grammar (${tool.format.syntax || "grammar"}):\n${tool.format.definition}` : "";
      ir.tools.push({
        name,
        description: `${tool.description || ""}\n\nPass the complete raw input as the "input" string.${grammar}`,
        parameters: CUSTOM_TOOL_SCHEMA,
      });
    } else if (tool?.type === "namespace" && Array.isArray(tool.tools)) {
      for (const child of tool.tools) {
        if (child?.type !== "function") continue;
        const name = ir.toolNames.add({ name: child.name, namespace: tool.name });
        const prefix = tool.description ? `[${tool.name}: ${tool.description}] ` : "";
        ir.tools.push({ name, description: `${prefix}${child.description || ""}`, parameters: child.parameters || { type: "object", properties: {} } });
      }
    } else {
      // Hosted tools (web_search, tool_search, image_generation, ...) exist only
      // on OpenAI's servers; a routed provider cannot run them.
      ir.dropped.tools.push(tool?.type || "unknown");
    }
  }

  const input = typeof body.input === "string" ? [{ type: "message", role: "user", content: body.input }] : body.input || [];
  for (const item of input) {
    const type = item?.type || (item?.role ? "message" : undefined);
    if (type === "message") {
      const parts = responsesContent(item.content);
      if (item.role === "system" || item.role === "developer") {
        const text = textOf(parts);
        if (text) system.push(text);
      } else if (parts.length) {
        for (const part of parts) pushPart(ir, item.role === "assistant" ? "assistant" : "user", part);
      }
    } else if (type === "function_call") {
      const name = wireNameFor(item.name, item.namespace);
      callNames.set(item.call_id, name);
      pushPart(ir, "assistant", { type: "tool_call", id: item.call_id, name, arguments: item.arguments || "{}" });
    } else if (type === "custom_tool_call") {
      const name = wireNameFor(item.name);
      callNames.set(item.call_id, name);
      pushPart(ir, "assistant", { type: "tool_call", id: item.call_id, name, arguments: JSON.stringify({ input: item.input ?? "" }) });
    } else if (type === "local_shell_call") {
      callNames.set(item.call_id, "local_shell");
      pushPart(ir, "assistant", { type: "tool_call", id: item.call_id, name: "local_shell", arguments: JSON.stringify(item.action || {}) });
    } else if (type === "function_call_output" || type === "custom_tool_call_output" || type === "local_shell_call_output") {
      pushPart(ir, "user", { type: "tool_result", callId: item.call_id, content: responsesOutput(item.output) });
    } else if (type === "compaction") {
      const decoded = decodeCompaction(item);
      if (decoded) pushPart(ir, "user", { type: "text", text: compactionSummaryText(decoded) });
      else countDropped(ir, "foreign_compaction");
    } else if (type === "compaction_trigger") {
      ir.hints.compaction = true;
    } else {
      // reasoning (opaque encrypted content), web_search_call, compaction
      // markers: nothing a different provider can read.
      countDropped(ir, type || "unknown");
    }
  }

  ir.system = system.join("\n\n");
  if (ir.hints.compaction) {
    pushPart(ir, "user", { type: "text", text: COMPACTION_INSTRUCTIONS });
    ir.toolChoice = "none";
  }
  ir.stream = Boolean(body.stream);
  ir.maxOutputTokens = body.max_output_tokens ?? undefined;
  ir.temperature = body.temperature ?? undefined;
  ir.topP = body.top_p ?? undefined;
  ir.reasoningEffort = body.reasoning?.effort;
  ir.sessionKey = body.prompt_cache_key || undefined;
  ir.parallelToolCalls = body.parallel_tool_calls;
  const choice = body.tool_choice;
  if (ir.hints.compaction) ir.toolChoice = "none";
  else if (choice === "none" || choice === "required" || choice === "auto") ir.toolChoice = choice;
  else if (choice?.type === "function" && choice.name) ir.toolChoice = { name: wireNameFor(choice.name, choice.namespace) };
  return ir;
}

// ------------------------------------------------------------- Messages

function anthropicBlocks(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  const parts = [];
  for (const block of content || []) {
    if (block?.type === "text") parts.push({ type: "text", text: block.text || "" });
    else if (block?.type === "image") {
      const source = block.source || {};
      if (source.type === "base64") parts.push({ type: "image", mediaType: source.media_type, data: source.data });
      else if (source.type === "url") parts.push({ type: "image", url: source.url });
    } else if (block?.type === "tool_use") {
      parts.push({ type: "tool_call", id: block.id, name: wireNameFor(block.name), arguments: JSON.stringify(block.input ?? {}) });
    } else if (block?.type === "tool_result") {
      const content = typeof block.content === "string" ? block.content : anthropicBlocks(block.content || []);
      parts.push({ type: "tool_result", callId: block.tool_use_id, content, isError: Boolean(block.is_error) });
    } else if (block?.type === "document") {
      const source = block.source || {};
      if (source.type === "text") parts.push({ type: "text", text: source.data || "" });
      else parts.push({ type: "text", text: `[document omitted: ${block.title || source.media_type || "document"}]` });
    }
    // thinking / redacted_thinking carry provider-signed state that only the
    // same provider can verify; they are dropped on translation.
  }
  return parts;
}

const THINKING_EFFORT = [
  [24_000, "high"],
  [8_000, "medium"],
  [0, "low"],
];

export function messagesToIR(body) {
  const ir = blankIR();
  ir.system = typeof body.system === "string" ? body.system : textOf(anthropicBlocks(body.system || []));
  for (const tool of body.tools || []) {
    if (tool?.type && tool.type !== "custom") {
      ir.dropped.tools.push(tool.type);
      continue;
    }
    const name = ir.toolNames.add({ name: tool.name });
    ir.tools.push({ name, description: tool.description || "", parameters: tool.input_schema || { type: "object", properties: {} } });
  }
  for (const message of body.messages || []) {
    // Claude Code sends some context (its agent listing) as a system-role
    // message inside `messages`. It is instruction, not the user's words:
    // folding it into the user turn would make every request look like it
    // was about whatever that listing mentions.
    if (message.role === "system") {
      const text = typeof message.content === "string" ? message.content : textOf(anthropicBlocks(message.content || []));
      if (text) ir.system = ir.system ? `${ir.system}\n\n${text}` : text;
      continue;
    }
    const role = message.role === "assistant" ? "assistant" : "user";
    for (const part of anthropicBlocks(message.content)) pushPart(ir, role, part);
  }
  ir.stream = Boolean(body.stream);
  ir.maxOutputTokens = body.max_tokens;
  ir.temperature = body.temperature ?? undefined;
  ir.topP = body.top_p ?? undefined;
  ir.stop = body.stop_sequences;
  if (body.thinking?.type === "enabled") {
    const budget = Number(body.thinking.budget_tokens || 0);
    ir.reasoningEffort = THINKING_EFFORT.find(([floor]) => budget >= floor)[1];
  }
  const userId = body.metadata?.user_id;
  ir.sessionKey = typeof userId === "string" ? (/session_([0-9a-f-]{8,})/i.exec(userId)?.[1] || userId) : undefined;
  const choice = body.tool_choice;
  if (choice?.type === "any") ir.toolChoice = "required";
  else if (choice?.type === "none") ir.toolChoice = "none";
  else if (choice?.type === "tool" && choice.name) ir.toolChoice = { name: wireNameFor(choice.name) };
  return ir;
}

// ------------------------------------------------------------- Chat

function chatContent(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  const parts = [];
  for (const part of content || []) {
    if (part?.type === "text") parts.push({ type: "text", text: part.text || "" });
    else if (part?.type === "image_url") parts.push(imagePart(part.image_url?.url || part.image_url));
  }
  return parts;
}

export function chatToIR(body) {
  const ir = blankIR();
  const system = [];
  for (const tool of body.tools || []) {
    if (tool?.type !== "function" || !tool.function?.name) {
      ir.dropped.tools.push(tool?.type || "unknown");
      continue;
    }
    const name = ir.toolNames.add({ name: tool.function.name });
    ir.tools.push({ name, description: tool.function.description || "", parameters: tool.function.parameters || { type: "object", properties: {} } });
  }
  for (const message of body.messages || []) {
    if (message.role === "system" || message.role === "developer") {
      const text = textOf(chatContent(message.content));
      if (text) system.push(text);
    } else if (message.role === "assistant") {
      for (const part of chatContent(message.content)) pushPart(ir, "assistant", part);
      for (const call of message.tool_calls || []) {
        pushPart(ir, "assistant", {
          type: "tool_call",
          id: call.id,
          name: wireNameFor(call.function?.name),
          arguments: call.function?.arguments || "{}",
        });
      }
    } else if (message.role === "tool") {
      const parts = chatContent(message.content);
      pushPart(ir, "user", {
        type: "tool_result",
        callId: message.tool_call_id,
        content: parts.every((part) => part.type === "text") ? textOf(parts) : parts,
      });
    } else {
      for (const part of chatContent(message.content)) pushPart(ir, "user", part);
    }
  }
  ir.system = system.join("\n\n");
  ir.stream = Boolean(body.stream);
  ir.maxOutputTokens = body.max_completion_tokens ?? body.max_tokens ?? undefined;
  ir.temperature = body.temperature ?? undefined;
  ir.topP = body.top_p ?? undefined;
  ir.stop = typeof body.stop === "string" ? [body.stop] : body.stop;
  ir.reasoningEffort = body.reasoning_effort;
  ir.includeUsage = Boolean(body.stream_options?.include_usage);
  ir.sessionKey = body.user || undefined;
  const choice = body.tool_choice;
  if (choice === "none" || choice === "required" || choice === "auto") ir.toolChoice = choice;
  else if (choice?.type === "function" && choice.function?.name) ir.toolChoice = { name: wireNameFor(choice.function.name) };
  return ir;
}
