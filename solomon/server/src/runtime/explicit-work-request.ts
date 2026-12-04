import { isSnippetRequest } from './snippet-request.js';

/** Quoted artifact content is data, not a fresh task. Apostrophes inside words remain. */
export function unquotedRequest(text: string): string {
  return text.replace(/"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|(?<!\w)'(?:\\.|[^'\\])*'(?!\w)/g, '');
}
const PLANNING_ASK = /(?:^\s*|[.!?;,]\s*|\b(?:and|but)\s+)(?:what(?:['’]s|\s+is)\s+(?:(?:the|our|my|your)\s+)?(?:plan|strategy|approach|next\s+steps?)\b|(?:how|what)\s+should\s+(?:i|we|you)\b|what\s+(?:still\s+)?(?:needs?|must)\s+(?:fixing|changing|repairing)\b|help\s+(?:me|us)\s+plan\b|(?:give|make|draft|outline)\s+(?:me|us)\s+(?:a\s+)?(?:plan|strategy)\b)/i;
export function isPlanningAsk(text: string): boolean { return PLANNING_ASK.test(unquotedRequest(text)); }

const POLITE = /^(?:solomon[, ]+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?/i;
const REPLY = /^(?:tell\s+(?:them|him|her)|say\b|reply\b|respond\b|write\s+back\b|let\s+(?:them|him|her)\s+know\b)/i;
const RECORD_WRITE = /^(?:add|write|create|update|change|move|set)\s+(?:(?:me|a|an|the|my|our)\s+)*(?:note|lead|deal|contact|customer|status|appointment)\b/i;
const SOFTWARE = /\b(?:code|source|implementation|component|codebase|repository|repo|pull\s+request|draft\s+pr|diff|patch|ui|user\s+interface|canvas|dom|web\s*site|web\s*app|app|application|dashboard|api|server|cli|office\s+floor|meeting\s+(?:orb|inbox)|batch\s+list)\b/i;
const FEATURE = /\b(?:paging|pagination|cursor|keybindings?|keyboard\s+focus|keydown|keyup|wasd|event\s+(?:handler|listener)|pointer\s+capture|click\s+(?:back|focus))\b/i;
const EDIT = /^(?:fix|repair|debug|patch|change|modify|add|update|implement|refactor|replace|remove)\b/i;
const BUILD = /^(?:build|write|create|generate|code|make|develop)\b/i;
// The software must be the object being built, not an incidental subject in an image or message.
const BUILD_OBJECT = /^(?:build|write|create|generate|code|make|develop)\s+(?:(?:me|us|a|an|the|my|our|your|new|simple|small|local|react|typescript|python|node(?:\.js)?)\s+)*(?:web\s*site|web\s*app|app|application|dashboard|api|server|cli|component|codebase|repository)\b/i;
const REVIEW = /^(?:review|audit|inspect|evaluate|check)\b/i;
const REVIEW_CONTEXT = /\b(?:code|source|implementation|pull\s+request|draft\s+pr|diff|patch|repository|repo|component|owner\s+gates?)\b/i;

/** Explicit work owns its subject before broad tool nouns or an old reply loop can claim it. */
export function explicitWorkRequest(text: string): 'decision' | 'codegen' | null {
  const request = unquotedRequest(String(text ?? '')).trim().replace(POLITE, '');
  if (REPLY.test(request) || RECORD_WRITE.test(request)) return null;
  if (isSnippetRequest(text)) return 'codegen';
  if (isPlanningAsk(text)) return 'decision';
  const head = request.split(/[.!?;:]|\b(?:that|which|so|for)\b/i)[0] ?? '';
  if (REVIEW.test(head) && SOFTWARE.test(head) && REVIEW_CONTEXT.test(request)) return 'decision';
  if (EDIT.test(head) && SOFTWARE.test(head) && (FEATURE.test(request) || /\b(?:code|source|component|codebase|repository|repo|ui|canvas|dom|api)\b/i.test(head))) return 'codegen';
  if (BUILD.test(head) && BUILD_OBJECT.test(head)) return 'codegen';
  return null;
}
