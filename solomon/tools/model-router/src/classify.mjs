// Intent: what kind of task is this request? Deterministic and explainable.
// Every signal that moved the decision is returned so the audit record can say
// why ("tools present", "~180k tokens", "latest user turn has an image").

const IMAGE_TOKENS = 1600;

function partText(part) {
  if (part.type === "text") return part.text || "";
  if (part.type === "tool_call") return `${part.name || ""}${part.arguments || ""}`;
  if (part.type === "tool_result") {
    return typeof part.content === "string" ? part.content : (part.content || []).map(partText).join("");
  }
  return "";
}

function countImages(parts) {
  let images = 0;
  for (const part of parts || []) {
    if (part.type === "image") images += 1;
    if (part.type === "tool_result" && Array.isArray(part.content)) images += countImages(part.content);
  }
  return images;
}

// Errs high on purpose (chars / 3.5): a candidate is filtered on context window
// with this number, and overestimating only costs a slightly bigger model.
export function estimateTokens(ir) {
  let chars = (ir.system || "").length;
  let images = 0;
  for (const message of ir.messages || []) {
    for (const part of message.content || []) chars += partText(part).length;
    images += countImages(message.content);
  }
  for (const tool of ir.tools || []) chars += JSON.stringify(tool).length;
  return Math.ceil(chars / 3.5) + images * IMAGE_TOKENS;
}

export function needsImages(ir) {
  return (ir.messages || []).some((message) => countImages(message.content) > 0);
}

// The latest instruction a person (or the harness on their behalf) wrote: the
// last user message that carries text, skipping messages that only return
// tool results. Inside one agent loop this stays the task's own wording, so
// the class does not flip from turn to turn.
export function lastInstruction(ir) {
  for (let index = (ir.messages || []).length - 1; index >= 0; index -= 1) {
    const message = ir.messages[index];
    if (message.role !== "user") continue;
    const text = (message.content || [])
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      // Harness-injected context (Claude Code reminders, Codex environment
      // blocks) is not the instruction; matching it would make every task hard.
      .replace(/<(system-reminder|environment_context|user_instructions)>[\s\S]*?<\/\1>/g, "");
    if (text.trim()) return text;
  }
  return "";
}

// "Hard" work stays on frontier models no matter how cheap the routine path
// is: architecture and governance decisions, anything touching money,
// credentials or outreach. Patterns live in the routing policy (hardSignals).
export function hardSignal(text, policy) {
  for (const pattern of policy?.hardSignals || []) {
    let regex;
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      continue;
    }
    const match = regex.exec(text);
    if (match) return match[0];
  }
  return undefined;
}

export function classifyTask(ir, { requested, policy }) {
  const signals = [];
  const estimatedTokens = estimateTokens(ir);
  const lastUser = [...(ir.messages || [])].reverse().find((message) => message.role === "user");
  const hard = ir.hints?.compaction ? undefined : hardSignal(lastInstruction(ir), policy);
  const images = needsImages(ir);
  const effort = String(ir.reasoningEffort || "").toLowerCase();
  let taskClass;

  if (ir.hints?.compaction) {
    taskClass = "compaction";
    signals.push("harness asked for context compaction");
  } else if (hard) {
    taskClass = "hard";
    signals.push(`instruction mentions "${hard}" (hard-task signal)`);
  } else if (lastUser && countImages(lastUser.content) > 0) {
    taskClass = "vision";
    signals.push("latest user turn has an image");
  } else if (estimatedTokens > 150_000) {
    taskClass = "long-context";
    signals.push(`~${estimatedTokens} tokens in context`);
  } else if (requested?.kind === "alias" && requested.tier === "haiku") {
    taskClass = "quick";
    signals.push("harness asked for its small/fast tier");
  } else if (["high", "xhigh", "max", "ultra"].includes(effort)) {
    taskClass = "reason";
    signals.push(`reasoning effort ${effort}`);
  } else if ((ir.tools || []).length) {
    taskClass = "code";
    signals.push(`${ir.tools.length} tools offered (agentic coding turn)`);
  } else if (estimatedTokens <= (policy?.classes?.quick?.maxEstimatedTokens ?? 4000)) {
    taskClass = "quick";
    signals.push(`short request (~${estimatedTokens} tokens, no tools)`);
  } else {
    taskClass = "code";
    signals.push("default class for a longer request");
  }
  return {
    taskClass,
    signals,
    estimatedTokens,
    needs: { images, tools: (ir.tools || []).length > 0 },
  };
}
