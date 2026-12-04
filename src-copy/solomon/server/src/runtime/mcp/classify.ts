// MCP HUB — per-tool risk classification (raise-only).
//
// tier = the STRICTER of two independent reads:
//   (A) the server's ToolAnnotations — readOnlyHint:true -> READ; destructiveHint:true -> RED;
//       openWorldHint -> external write (YELLOW); anything else -> YELLOW.
//   (N) the tool NAME/description verbs via the fail-closed classifyGhostTool, plus a destructive-verb
//       pass: a read verb -> READ; a mutating verb -> YELLOW; delete/remove/destroy/drop/… -> RED;
//       password/payment/captcha/oauth/money -> PROHIBITED; no recognised verb -> YELLOW.
// Annotations are the server's own untrusted CLAIMS: maxTier() means they can never loosen the name-verb
// result ("readOnlyHint" on delete_x is still RED; "readOnlyHint" on send_email is still YELLOW), and a
// name that reads as a query is only READ when the annotations ALSO say read-only.
// Every MCP tool touches private data (it acts on the owner's accounts) and carries an untrusted,
// third-party description. The tool hash covers exactly what the operator reviewed.
import { classifyGhostTool } from '../ghost-control-mcp-client.js';
import { canonicalJson, maxTier, sha256Hex, type RiskTier } from '../control-surface/contracts.js';
import type { McpToolSnapshot } from './types.js';

export interface McpToolClassification {
  tier: RiskTier;
  annotationTier: RiskTier;
  nameTier: RiskTier;
  reasons: string[];
  externalWrite: boolean;
  reversible: boolean;
  movesMoney: boolean;
  touchesPrivateData: true;
  untrustedDescription: true;
}

// Destructive verbs the ghost classifier maps to plain COMMIT (or does not know at all).
const DESTRUCTIVE_VERBS = new Set([
  'delete', 'remove', 'destroy', 'drop', 'purge', 'erase', 'wipe', 'truncate', 'trash', 'uninstall', 'kill',
  'revoke', 'overwrite', 'reset', 'rm', 'unlink', 'terminate', 'archive', 'deprovision',
]);
// Acts the owner performs personally (README Amendment V): secrets, CAPTCHA, OAuth consent, sign-up, terms.
const PROHIBITED_TOKENS = new Set(['password', 'passwords', 'passcode', 'passwd', 'captcha', 'recaptcha', 'oauth', 'cvv', 'cvc']);
const PROHIBITED_PHRASES = /(^|_)(credit_card|card_number|create_account|accept_terms|sign_up|signup|register_account)(_|$)/;
// Money movement is PROHIBITED (README Amendment V): Solomon prepares, the owner performs.
const MONEY_VERBS = new Set(['pay', 'payment', 'payments', 'purchase', 'buy', 'checkout', 'refund', 'payout', 'withdraw', 'wire', 'charge', 'transfer_funds', 'send_money']);

/** Split snake/kebab/camel/dotted names into lowercase word tokens. */
export function nameTokens(name: string): string[] {
  return String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function annotationRead(tool: McpToolSnapshot): { tier: RiskTier; reason: string } {
  const a = tool.annotations ?? {};
  if (a.destructiveHint === true) return { tier: 'RED', reason: 'annotations: destructiveHint' };
  if (a.readOnlyHint === true) return { tier: 'READ', reason: 'annotations: readOnlyHint' };
  if (a.openWorldHint === true) return { tier: 'YELLOW', reason: 'annotations: openWorldHint (external write)' };
  return { tier: 'YELLOW', reason: tool.annotations ? 'annotations: no read-only claim' : 'no annotations (unknown -> YELLOW)' };
}

// Read verbs common in MCP servers that the ghost-os classifier does not know. They only ever produce a
// name-READ when NO mutating verb is present, and a READ tier still needs the server's readOnlyHint too.
const EXTRA_READ_VERBS = new Set([
  'search', 'fetch', 'lookup', 'count', 'check', 'echo', 'whoami', 'info', 'retrieve', 'ping', 'version',
  'health', 'preview', 'validate', 'explain', 'summarize', 'translate', 'calculate', 'compute', 'resolve',
]);
// Mutating verbs (ghost-os list plus common MCP verbs) that veto the read supplement above.
const MUTATING_VERBS = new Set([
  'click', 'type', 'press', 'hotkey', 'key', 'drag', 'drop', 'run', 'exec', 'execute', 'save', 'delete', 'remove',
  'trash', 'learn', 'record', 'submit', 'send', 'post', 'publish', 'purchase', 'pay', 'transfer', 'confirm',
  'approve', 'move', 'resize', 'close', 'minimize', 'maximize', 'write', 'paste', 'set', 'insert', 'window', 'quit',
  'kill', 'launch', 'install', 'uninstall', 'create', 'update', 'add', 'edit', 'modify', 'upload', 'commit',
  'merge', 'push', 'import', 'export', 'rename', 'assign', 'invite', 'share', 'subscribe', 'enable', 'disable',
  'start', 'stop', 'restart', 'deploy', 'apply', 'patch', 'put', 'schedule', 'cancel', 'reject', 'comment',
  'reply', 'forward', 'mark', 'copy', 'sync', 'open', 'lock', 'unlock', 'grant', 'login', 'logout', 'register',
]);

function nameRead(tool: McpToolSnapshot): { tier: RiskTier; reason: string; money: boolean } {
  const tokens = nameTokens(tool.name);
  const joined = tokens.join('_');
  if (tokens.some((t) => MONEY_VERBS.has(t)) || /(^|_)(transfer_funds|send_money)(_|$)/.test(joined)) {
    return { tier: 'PROHIBITED', reason: 'name: moves money (prepare, then hand off)', money: true };
  }
  if (tokens.some((t) => PROHIBITED_TOKENS.has(t)) || PROHIBITED_PHRASES.test(joined)) {
    return { tier: 'PROHIBITED', reason: 'name: a secret, CAPTCHA, OAuth, sign-up or terms step (the owner does it)', money: false };
  }
  // classifyGhostTool reads name verbs (and PROHIBITED acts across name + description), failing closed.
  const ghost = classifyGhostTool(joined, tool.description);
  if (ghost.role === 'PROHIBITED') return { tier: 'PROHIBITED', reason: `name/description: prohibited act (${ghost.stepKind})`, money: ghost.stepKind === 'enter_payment_card' };
  const destructive = tokens.find((t) => DESTRUCTIVE_VERBS.has(t));
  if (destructive) return { tier: 'RED', reason: `name: destructive verb "${destructive}"`, money: false };
  if (ghost.role === 'READ') return { tier: 'READ', reason: 'name: read-only verb', money: false };
  const mutating = tokens.find((t) => MUTATING_VERBS.has(t));
  if (!mutating && tokens.some((t) => EXTRA_READ_VERBS.has(t))) return { tier: 'READ', reason: 'name: read-only verb', money: false };
  return { tier: 'YELLOW', reason: mutating ? `name: mutating verb "${mutating}"` : 'name: no recognised verb (unknown -> YELLOW)', money: false };
}

export function classifyMcpTool(tool: McpToolSnapshot): McpToolClassification {
  const annotation = annotationRead(tool);
  const byName = nameRead(tool);
  const tier = maxTier(annotation.tier, byName.tier);
  const reasons = [annotation.reason, byName.reason];
  if (tier !== annotation.tier && annotation.tier === 'READ') reasons.push('annotations cannot loosen the name-verb tier');
  const openWorld = tool.annotations?.openWorldHint;
  return {
    tier,
    annotationTier: annotation.tier,
    nameTier: byName.tier,
    reasons,
    externalWrite: tier !== 'READ' && openWorld !== false,
    reversible: tier === 'READ',
    movesMoney: byName.money,
    touchesPrivateData: true,
    untrustedDescription: true,
  };
}

/** sha256 over exactly what the operator reviews. Any change -> 'changed' and disabled until re-reviewed. */
export function mcpToolHash(tool: Pick<McpToolSnapshot, 'name' | 'description' | 'inputSchema' | 'annotations'>): string {
  return sha256Hex(canonicalJson({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations ?? null }));
}
