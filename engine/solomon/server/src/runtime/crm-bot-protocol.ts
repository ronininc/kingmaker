// THE BOT PROTOCOL — how Solomon finds an attached CRM's bots, whichever CRM it is (operator, 2026-10-06: "solomon is
// supposed to go into crms agnostically"). Four roles; each CRM names its tools as it likes and DECLARES the role on each
// (tools/list `_meta['solomon/role']`). Pure and dependency-free: the CRM bindings import it without loading the sandbox.

/** The four roles a CRM offers to have its bots run here. Runs need both run roles; Save to Solomon needs both export roles. */
export interface BotProtocolTools { claimRuns: string; reportRun: string; claimExports: string | null; reportExport: string | null }
export type BotRole = keyof BotProtocolTools;
/** What a CRM declares on each tool (tools/list `_meta['solomon/role']`) so Solomon finds it whatever it is named. */
export const BOT_PROTOCOL_ROLES: Record<BotRole, string> = { claimRuns: 'bot.claim_runs', reportRun: 'bot.report_run', claimExports: 'bot.claim_exports', reportExport: 'bot.report_export' };
export const BOT_ROLE_META_KEY = 'solomon/role';
/** The spine's naming convention (crm-connector-mcp DEFAULT_MCP_CRM_TOOLS), for a CRM that declares nothing. */
export const DEFAULT_BOT_TOOLS: BotProtocolTools = { claimRuns: 'crm.botClaimRuns', reportRun: 'crm.botReportRun', claimExports: 'crm.botClaimExports', reportExport: 'crm.botReportExport' };

/**
 * Which of a CRM's listed tools play the bot roles, or null when it offers no runnable protocol. Per role: the binding's
 * own name (if listed), else the tool that declares the role, else the convention name (if listed).
 */
export function resolveBotProtocol(listed: ReadonlyArray<{ name: string; _meta?: Record<string, unknown> | null }>, overrides: Partial<Record<BotRole, string>> = {}): BotProtocolTools | null {
  const names = new Set(listed.map((t) => t.name));
  const pick = (role: BotRole): string | null => {
    const own = overrides[role];
    if (own && names.has(own)) return own;
    const declared = listed.find((t) => t._meta?.[BOT_ROLE_META_KEY] === BOT_PROTOCOL_ROLES[role]);
    if (declared) return declared.name;
    const conventional = DEFAULT_BOT_TOOLS[role];
    return conventional && names.has(conventional) ? conventional : null;
  };
  const claimRuns = pick('claimRuns');
  const reportRun = pick('reportRun');
  if (!claimRuns || !reportRun) return null;
  const claimExports = pick('claimExports');
  const reportExport = pick('reportExport');
  return { claimRuns, reportRun, claimExports: claimExports && reportExport ? claimExports : null, reportExport: claimExports && reportExport ? reportExport : null };
}

/** One attached CRM, as the runner sees it. Any CRM connection can be one (see crm-bot-loop.ts). */
export interface BotCrmPort {
  /** The attached CRM's id (its binding's crmId): receipts, logs and skill folders are keyed by it. */
  crmId: string;
  label: string;
  /** Only an operator-owned CRM may feed Solomon's knowledge base. */
  ownedByOperator: boolean;
  tools: BotProtocolTools;
  /** Call a listed tool; resolves to its data, throws a readable error on failure. */
  callTool<T = unknown>(tool: string, args: Record<string, unknown>): Promise<T>;
}
