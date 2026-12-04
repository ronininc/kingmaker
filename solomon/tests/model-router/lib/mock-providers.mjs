// Loopback stand-ins for real providers. Each one checks that the forwarder
// injected exactly its own key, records every request (headers + body), and
// answers like a cooperative model: it echoes "Reply with exactly ..." markers,
// calls the probe tool when asked, and reads tool results back. Modes switch it
// into the failures the router must handle (out of credit, bad key, transport).

import http from "node:http";

function lastUserText(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    const text = (message.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    if (text) return text;
  }
  return "";
}

function allText(messages) {
  return JSON.stringify(messages);
}

// Decide what the "model" says: { text } or { tool: {name, args} }.
// toolNames: tools offered this turn; toolResults: tool outputs already in history.
export function brain({ messages, tools, label, toolResults = [] }) {
  const user = lastUserText(messages);
  const everything = allText(messages);
  const toolNames = (tools || []).map((tool) => tool.function?.name || tool.name).filter(Boolean);
  const probe = /Call the smr_probe tool with value \\?"([^"\\]+)\\?"/.exec(user);
  if (probe && tools?.length) return { tool: { name: "smr_probe", args: { value: probe[1] } } };
  const word = /The word is ([A-Z0-9]+)\./.exec(everything);
  if (word && /only the word/i.test(user)) return { text: word[1] };
  const exact = /Reply with exactly this text and nothing else: (\S+)/.exec(user);
  if (exact) return { text: exact[1] };
  if (/about to be compacted/.test(user)) return { text: "SMR_SUMMARY: the user greeted the assistant; nothing else happened." };
  if (/\[Summary of the earlier conversation/.test(everything)) return { text: `Continuing after compaction. MOCK_${label.toUpperCase()}_RESUMED` };
  // A real agent loop: run a shell command through the harness's own tool,
  // then report what it printed.
  const shell = /run the shell command: ([A-Za-z0-9_ .-]+)/i.exec(everything);
  if (shell) {
    if (toolResults.length) return { text: `Tool said: ${toolResults.at(-1).trim().slice(0, 200)}` };
    if (toolNames.includes("Bash")) return { tool: { name: "Bash", args: { command: shell[1], description: "run the requested command" } } };
    if (toolNames.includes("exec_command")) return { tool: { name: "exec_command", args: { cmd: shell[1] } } };
  }
  return { text: `Hello from the ${label} mock. MOCK_${label.toUpperCase()}_OK` };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function sse(res, frames) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const frame of frames) res.write(frame);
  res.end();
}

// Every tool call gets its own id, as a real model's would; harnesses match
// results to calls by id and treat a repeated id as an answered call.
let callCounter = 0;
const nextCallId = (prefix) => `${prefix}${(callCounter += 1)}`;

function chatResponse(res, body, answer, promptTokens = 120) {
  const callId = nextCallId("call_mock");
  const usage = { prompt_tokens: promptTokens, completion_tokens: 12, total_tokens: promptTokens + 12 };
  if (body.stream) {
    const frames = [];
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    frames.push(chunk({ role: "assistant", content: "" }));
    if (answer.text) for (const piece of answer.text.match(/.{1,5}/gs)) frames.push(chunk({ content: piece }));
    if (answer.tool) {
      const args = JSON.stringify(answer.tool.args);
      frames.push(chunk({ tool_calls: [{ index: 0, id: callId, type: "function", function: { name: answer.tool.name, arguments: "" } }] }));
      frames.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 6) } }] }));
      frames.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] }));
    }
    frames.push(chunk({}, answer.tool ? "tool_calls" : "stop"));
    frames.push(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
    frames.push("data: [DONE]\n\n");
    return sse(res, frames);
  }
  const message = answer.tool
    ? { role: "assistant", content: null, tool_calls: [{ id: callId, type: "function", function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.args) } }] }
    : { role: "assistant", content: answer.text };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "c1", object: "chat.completion", choices: [{ index: 0, message, finish_reason: answer.tool ? "tool_calls" : "stop" }], usage }));
}

function anthropicResponse(res, body, answer) {
  const callId = nextCallId("toolu_mock");
  const usage = { input_tokens: 150, output_tokens: 9 };
  if (body.stream) {
    const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
    const frames = [frame("message_start", { message: { id: "msg_mock", type: "message", role: "assistant", model: body.model, content: [], usage: { input_tokens: 150, output_tokens: 1 } } })];
    if (answer.text) {
      frames.push(frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
      for (const piece of answer.text.match(/.{1,5}/gs)) frames.push(frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } }));
      frames.push(frame("content_block_stop", { index: 0 }));
    }
    if (answer.tool) {
      const args = JSON.stringify(answer.tool.args);
      frames.push(frame("content_block_start", { index: 1, content_block: { type: "tool_use", id: callId, name: answer.tool.name, input: {} } }));
      frames.push(frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: args.slice(0, 4) } }));
      frames.push(frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: args.slice(4) } }));
      frames.push(frame("content_block_stop", { index: 1 }));
    }
    frames.push(frame("message_delta", { delta: { stop_reason: answer.tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 9 } }));
    frames.push(frame("message_stop", {}));
    return sse(res, frames);
  }
  const content = answer.tool
    ? [{ type: "tool_use", id: callId, name: answer.tool.name, input: answer.tool.args }]
    : [{ type: "text", text: answer.text }];
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", model: body.model, content, stop_reason: answer.tool ? "tool_use" : "end_turn", usage }));
}

// expectedKey null: a keyless local provider (an Ollama stand-in).
// script(ctx): optional; returns an answer ({ text } | { tool }) to override
// the default brain, e.g. to drive a real harness through its own tools.
export function startMockProvider({ kind, expectedKey, label, models, script }) {
  const state = { mode: "ok", requests: [], promptTokens: 120 };
  const server = http.createServer(async (req, res) => {
    const text = await readBody(req);
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { unparsed: true };
    }
    state.requests.push({ method: req.method, path: req.url, headers: { ...req.headers }, body, raw: text });
    const presented = kind === "chat" ? req.headers.authorization : req.headers["x-api-key"];
    const expected = kind === "chat" ? `Bearer ${expectedKey}` : expectedKey;
    if ((expectedKey !== null && presented !== expected) || state.mode === "unauthorized") {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { type: "authentication_error", message: "invalid api key" } }));
    }
    if (req.method === "GET" && req.url.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model", context_length: 128000 })) }));
    }
    if (state.mode === "quota") {
      res.writeHead(402, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Insufficient Balance", type: "insufficient_quota" } }));
    }
    if (state.mode === "transport") return req.socket.destroy();
    if (kind === "chat") {
      const toolResults = (body.messages || []).filter((message) => message.role === "tool").map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));
      const ctx = { messages: body.messages || [], tools: body.tools, label, toolResults, raw: text };
      const answer = script?.(ctx) || brain(ctx);
      return chatResponse(res, body, answer, state.promptTokens);
    }
    const messages = [...(body.messages || [])];
    const toolResults = messages
      .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
      .filter((block) => block.type === "tool_result")
      .map((block) => (typeof block.content === "string" ? block.content : (block.content || []).map((part) => part.text || "").join("")));
    const scripted = script?.({
      toolResults,
      messages: messages.map((message) => ({ role: message.role, content: typeof message.content === "string" ? message.content : message.content.filter((block) => block.type === "text") })),
      tools: body.tools,
      label,
      raw: text,
    });
    const answer = scripted || brain({
      toolResults,
      messages: messages.map((message) => ({
        role: message.role,
        content: typeof message.content === "string" ? message.content : message.content.map((block) => (block.type === "text" ? block : block.type === "tool_result" ? { type: "text", text: typeof block.content === "string" ? block.content : JSON.stringify(block.content) } : { type: "other" })),
      })),
      tools: body.tools,
      label,
    });
    return anthropicResponse(res, body, answer);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        port,
        state,
        setMode: (mode) => (state.mode = mode),
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

// A stand-in for Codex's own OpenAI backend (native GPT models). In "limit"
// mode it answers like a plan whose weekly limit is used up.
export function startMockNative() {
  const state = { mode: "ok", requests: [] };
  const server = http.createServer(async (req, res) => {
    const text = await readBody(req);
    state.requests.push({ method: req.method, path: req.url, headers: { ...req.headers } });
    if (state.mode === "limit") {
      res.writeHead(429, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { type: "usage_limit_reached", message: "You've hit your usage limit.", resets_in_seconds: 3600 } }));
    }
    const item = { id: "msg_n", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "NATIVE_BACKEND_OK", annotations: [] }] };
    const frame = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(frame("response.created", { response: { id: "resp_n", object: "response", status: "in_progress", output: [] } }));
    res.write(frame("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } }));
    res.write(frame("response.output_text.delta", { item_id: "msg_n", output_index: 0, content_index: 0, delta: "NATIVE_BACKEND_OK" }));
    res.write(frame("response.output_item.done", { output_index: 0, item }));
    res.write(frame("response.completed", { response: { id: "resp_n", object: "response", status: "completed", output: [item], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } }));
    res.end();
    void text;
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, state, setMode: (mode) => (state.mode = mode), close: () => new Promise((done) => server.close(done)) }));
  });
}
