// Codex context compaction for routed models.
//
// Codex 0.160 compacts long sessions with a normal Responses request whose
// last input item is {type:"compaction_trigger"}, and it requires exactly one
// {type:"compaction", encrypted_content} item back. That payload is opaque to
// Codex and is replayed as the first item of later turns. A routed model
// cannot produce OpenAI's encrypted payload, so the router has the routed model
// write a factual summary and carries it in a router-owned envelope:
//
//   encrypted_content = "smr-compaction:v1:" + base64url(JSON{summary, model, at})
//
// It is an envelope, not encryption: it travels only between Codex and this
// router on loopback. On later turns the router unwraps it into a plainly
// labelled summary message. Native OpenAI compaction payloads are never
// touched (native models are relayed), and a foreign payload reaching a routed
// model is dropped, because no other provider can read it.

import { randomBytes } from "node:crypto";

export const COMPACTION_PREFIX = "smr-compaction:v1:";

export const COMPACTION_INSTRUCTIONS = [
  "The conversation above is about to be compacted to save context. Write the summary that will replace it.",
  "Include: the user's goals and explicit requirements (quote them when short); decisions made and why; files, commands and tools used and what they actually returned; current state of the work; open problems; the exact next steps.",
  "Be factual. Do not claim anything succeeded unless a tool result above shows it. Do not call tools. Output only the summary.",
].join("\n");

export function encodeCompaction({ summary, model }) {
  const payload = Buffer.from(JSON.stringify({ v: 1, summary, model, at: new Date().toISOString() }), "utf8").toString("base64url");
  return { type: "compaction", id: `cmp_${randomBytes(12).toString("hex")}`, encrypted_content: `${COMPACTION_PREFIX}${payload}` };
}

export function decodeCompaction(item) {
  const content = String(item?.encrypted_content || "");
  if (!content.startsWith(COMPACTION_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(content.slice(COMPACTION_PREFIX.length), "base64url").toString("utf8"));
    return typeof parsed?.summary === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function compactionSummaryText(decoded) {
  return `[Summary of the earlier conversation, written by ${decoded.model || "a routed model"} when the context was compacted]\n${decoded.summary}`;
}
