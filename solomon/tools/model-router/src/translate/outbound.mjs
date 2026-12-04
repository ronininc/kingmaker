// The canonical turn (IR) -> a provider's native request.
//
//   openai-chat          POST {baseUrl}/chat/completions
//   anthropic-messages   POST {baseUrl}/messages

const MISSING_RESULT = "[no result was recorded for this tool call]";

// Both protocols reject a tool call without a matching result (and a result
// without a call). History from an interrupted turn can have either; repair it
// rather than fail the whole conversation.
export function repairToolPairs(input) {
  const messages = input.map((message) => ({ ...message, content: [...message.content] }));
  const repaired = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = { ...messages[index], content: [...messages[index].content] };
    if (message.role === "assistant") {
      const calls = message.content.filter((part) => part.type === "tool_call");
      repaired.push(message);
      if (!calls.length) continue;
      const next = messages[index + 1];
      const answered = new Set(
        next?.role === "user" ? next.content.filter((part) => part.type === "tool_result").map((part) => part.callId) : [],
      );
      const missing = calls.filter((call) => !answered.has(call.id));
      if (missing.length) {
        const fill = missing.map((call) => ({ type: "tool_result", callId: call.id, content: MISSING_RESULT, isError: true }));
        if (next?.role === "user") {
          messages[index + 1] = { ...next, content: [...fill, ...next.content] };
        } else {
          repaired.push({ role: "user", content: fill });
        }
      }
    } else {
      const previous = repaired[repaired.length - 1];
      const callIds = new Set(
        previous?.role === "assistant" ? previous.content.filter((part) => part.type === "tool_call").map((part) => part.id) : [],
      );
      // Orphan results become plain text so their information is kept.
      message.content = message.content.map((part) =>
        part.type === "tool_result" && !callIds.has(part.callId)
          ? { type: "text", text: `[tool result ${part.callId}]: ${typeof part.content === "string" ? part.content : JSON.stringify(part.content)}` }
          : part,
      );
      // Results first, as Anthropic requires.
      message.content.sort((a, b) => (a.type === "tool_result" ? 0 : 1) - (b.type === "tool_result" ? 0 : 1));
      if (previous?.role === "user") previous.content.push(...message.content);
      else repaired.push(message);
    }
  }
  if (repaired[0]?.role === "assistant") repaired.unshift({ role: "user", content: [{ type: "text", text: "(continue)" }] });
  return repaired.filter((message) => message.content.length);
}

function resultText(content) {
  if (typeof content === "string") return content;
  return (content || [])
    .map((part) => (part.type === "text" ? part.text : part.type === "image" ? "[image]" : ""))
    .join("\n");
}

function dataUrl(part) {
  return part.url || `data:${part.mediaType || "image/png"};base64,${part.data}`;
}

// ------------------------------------------------------------- chat

export function irToChat(ir, model, provider) {
  const messages = [];
  if (ir.system) messages.push({ role: "system", content: ir.system });
  for (const message of repairToolPairs(ir.messages)) {
    if (message.role === "assistant") {
      const text = message.content.filter((part) => part.type === "text").map((part) => part.text).join("");
      const calls = message.content.filter((part) => part.type === "tool_call");
      messages.push({
        role: "assistant",
        content: text || (calls.length ? null : ""),
        ...(calls.length
          ? { tool_calls: calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments || "{}" } })) }
          : {}),
      });
      continue;
    }
    const pending = [];
    const flush = () => {
      if (!pending.length) return;
      const onlyText = pending.every((part) => part.type === "text");
      messages.push({
        role: "user",
        content: onlyText
          ? pending.map((part) => part.text).join("\n")
          : pending.map((part) =>
              part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: dataUrl(part) } },
            ),
      });
      pending.length = 0;
    };
    const images = [];
    for (const part of message.content) {
      if (part.type === "tool_result") {
        messages.push({ role: "tool", tool_call_id: part.callId, content: resultText(part.content) });
        if (Array.isArray(part.content)) images.push(...part.content.filter((item) => item.type === "image"));
      } else {
        pending.push(part);
      }
    }
    // Chat tool messages are text only; images a tool returned follow as user content.
    if (images.length && model.input.includes("image")) pending.unshift({ type: "text", text: "(images returned by the tool call above)" }, ...images);
    flush();
  }
  const body = {
    model: model.id,
    messages,
    stream: Boolean(ir.stream),
  };
  if (ir.stream) body.stream_options = { include_usage: true };
  if (ir.tools.length) {
    body.tools = ir.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
    if (ir.toolChoice && ir.toolChoice !== "auto") {
      body.tool_choice = typeof ir.toolChoice === "string" ? ir.toolChoice : { type: "function", function: { name: ir.toolChoice.name } };
    }
  }
  const maxTokens = ir.maxOutputTokens ?? undefined;
  if (maxTokens) body[provider.maxTokensField || "max_tokens"] = Math.min(maxTokens, model.maxOutput || maxTokens);
  if (ir.temperature != null) body.temperature = ir.temperature;
  if (ir.topP != null) body.top_p = ir.topP;
  if (ir.stop?.length) body.stop = ir.stop;
  if (ir.reasoningEffort && model.reasoningEffort) body.reasoning_effort = ir.reasoningEffort;
  return { path: "/chat/completions", body };
}

// ------------------------------------------------------------- anthropic

function anthropicId(id) {
  const clean = String(id || "").replace(/[^A-Za-z0-9_-]/g, "_");
  return clean || `toolu_${Math.random().toString(36).slice(2, 12)}`;
}

function anthropicImage(part) {
  return part.data
    ? { type: "image", source: { type: "base64", media_type: part.mediaType || "image/png", data: part.data } }
    : { type: "image", source: { type: "url", url: part.url } };
}

function parseArguments(text) {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : { value };
  } catch {
    return { _raw: String(text || "") };
  }
}

export function irToAnthropic(ir, model) {
  const messages = repairToolPairs(ir.messages).map((message) => ({
    role: message.role,
    content: message.content
      .map((part) => {
        if (part.type === "text") return part.text ? { type: "text", text: part.text } : undefined;
        if (part.type === "image") return anthropicImage(part);
        if (part.type === "tool_call") return { type: "tool_use", id: anthropicId(part.id), name: part.name, input: parseArguments(part.arguments) };
        if (part.type === "tool_result") {
          return {
            type: "tool_result",
            tool_use_id: anthropicId(part.callId),
            content:
              typeof part.content === "string"
                ? part.content
                : part.content.map((item) => (item.type === "image" ? anthropicImage(item) : { type: "text", text: item.text || "" })),
            ...(part.isError ? { is_error: true } : {}),
          };
        }
        return undefined;
      })
      .filter(Boolean),
  })).filter((message) => message.content.length);
  const body = {
    model: model.id,
    max_tokens: Math.min(ir.maxOutputTokens || model.maxOutput || 8192, model.maxOutput || 8192),
    messages,
    stream: Boolean(ir.stream),
  };
  if (ir.system) body.system = ir.system;
  if (ir.tools.length) {
    body.tools = ir.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
    if (ir.toolChoice === "required") body.tool_choice = { type: "any" };
    else if (ir.toolChoice === "none") body.tool_choice = { type: "none" };
    else if (ir.toolChoice?.name) body.tool_choice = { type: "tool", name: ir.toolChoice.name };
  }
  if (ir.temperature != null) body.temperature = ir.temperature;
  else if (ir.topP != null) body.top_p = ir.topP;
  if (ir.stop?.length) body.stop_sequences = ir.stop;
  return { path: "/messages", body };
}
