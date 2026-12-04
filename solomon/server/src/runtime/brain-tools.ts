// BRAIN TOOLS — the local brain's tool-calling layer (4.3 FIX2, owner ruling 2026-10-25:
// "You can't just bootstrap it. You actually have to wire it up to every tool so it knows it can
// call them all.").
//
// Bootstrapping the brain (bundled Ollama + provisioned models) made it able to TALK; nothing had
// ever registered the engine's tools with it, so a brain turn could only produce text — it could
// not calculate through the calculator, save a file, search, or reach an engine. This module is
// that registration: a manifest of the engine's callable tools (name, purpose, parameter schema,
// in the Ollama chat-tools shape) plus the executor that runs each call through the engine's own
// existing machinery — the grounded-answer web search, the capability-skill registry/executor,
// and the operator engines via the caller-injected planRoute. File tools are scoped to the brain
// workspace inside the data root (a real folder the owner can open), never the wider filesystem:
// a text turn's file power is a workspace, while project/artifact writes belong to the engines,
// which this manifest reaches through engine_route as proposals under the owner's go-ahead.
// Slice 2 (Phase 8) adopted the K Office tool into this manifest: kingmaker_office is defined
// once in lib/k-office.mjs, registered on the MCP layer in Slice 1, and executed here against
// the same office store — the brain can now read the office it supervises, read-only.
// Absorption test 1 (2026-10-29) adopted the companion's second tool the same way:
// kingmaker_binary_identify — the clean-room Detect It Easy remake (K Office repo,
// docs/absorption-die/) — is defined once in the companion's lib/binary-identify.mjs, registered
// in its COMPANION_TOOLS, and executed here against the INSTALLED add-on copy (the add-on
// loader's layout under the host state dir), so the brain can triage a binary for REA intake
// before any engine time is spent. Owner-ordered activation, 2026-10-29.
//
// Every call is recorded on the bundle (name, args, result) and written to the audit trail, so a
// turn's tool use is evidence, not a claim. Governance is not bypassed: capability-skill writes
// still refuse inside the executor without operator confirmation, and engine_route never executes
// a READY plan — it returns the proposal text; the owner's approval flow owns execution.

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { getDataRoot } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';
import { searchWeb } from '../intelligence/grounded-answer.js';
import { listCapabilitySkills } from './capability-skill-registry.js';
import { invokeCapabilitySkill } from './capability-skill-executor.js';

export interface BrainToolCall {
  name: string;
  args: Record<string, unknown>;
  result: string;
  ok: boolean;
}

export interface BrainToolContext {
  tenantId: string;
  conversationId?: string;
  /** Owner workspace for the file tools. Default: <data root>/brain-workspace. */
  workspaceDir?: string;
  /** K Office store folder for the kingmaker_office tool (Phase 8, Slice 2). Default: the office
   *  module's own default folder — the same folder the MCP layer reads (lib/k-office.mjs). */
  officeDir?: string;
  /** Add-ons root for companion tools adopted into this manifest (kingmaker_binary_identify).
   *  Default: the host's own state-dir rule (KINGMAKER_STATE_DIR / SOL_GHOST_HOME /
   *  ~/Library/Application Support/sol-ghost) + 'addons' — the same root the engine's add-on
   *  loader (lib/addons.mjs) installs into, so the brain executes the installed add-on copy. */
  addonsRoot?: string;
  /** The operator engines, injected by the conversation service (its own planRoute). Returns the
   *  engine's spoken line for the request — an answer, a question, or a proposal notice. */
  planRoute?: (route: string, text: string) => Promise<string>;
}

export interface BrainToolBundle {
  /** Ollama /api/chat `tools` array: the full callable manifest presented to the model. */
  tools: Array<Record<string, unknown>>;
  execute: (name: string, args: Record<string, unknown>) => Promise<string>;
  calls: BrainToolCall[];
}

// Every route here is backed by a real case in route-dispatch.ts planRoute — the manifest never
// advertises an engine that cannot answer. 'project' was listed in the first cut with no planRoute
// case behind it (projects/twins are planned inside the codegen/fabrication/world lanes), so it
// came out; 'create', 'render', 'introspection' and 'guarded-mutation' have real planners and
// were missing, so they went in (tool-wiring doctrine: registered means callable, no silent gaps).
const ENGINE_ROUTES = ['decision', 'crm', 'codegen', 'fabrication', 'world', 'connector', 'research', 'create', 'render', 'introspection', 'guarded-mutation'] as const;

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): Record<string, unknown> {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } };
}

export const BRAIN_TOOL_MANIFEST: Array<Record<string, unknown>> = [
  tool('calculate',
    'Evaluate an arithmetic expression exactly (numbers, + - * / % ^, parentheses, decimals). Use it for any arithmetic instead of working it out in your head.',
    { expression: { type: 'string', description: 'The arithmetic expression, e.g. "(17 + 25 + 42) * 3".' } },
    ['expression']),
  tool('current_time',
    'Get the current date and time on this machine.',
    {},
    []),
  tool('write_file',
    'Write text to a file in the owner workspace (a real folder on this machine) and report its path. Use it whenever the operator asks you to save, write down, or record something as a file.',
    {
      name: { type: 'string', description: 'File name, e.g. "lantern-poem.txt". Subfolders are allowed; absolute paths and ".." are refused.' },
      content: { type: 'string', description: 'The exact text to write into the file.' },
    },
    ['name', 'content']),
  tool('read_file',
    'Read a text file from the owner workspace.',
    { name: { type: 'string', description: 'File name, as given by write_file or list_files.' } },
    ['name']),
  tool('list_files',
    'List the files currently in the owner workspace.',
    {},
    []),
  tool('web_search',
    'Search the web and return the top results with their passages. Use it for current facts you do not know.',
    { query: { type: 'string', description: 'The search query.' } },
    ['query']),
  tool('capability_skills_list',
    'List the capability skills registered for this owner (connected API services) with their ids and operations, so you can call one with capability_skill_invoke.',
    {},
    []),
  tool('capability_skill_invoke',
    'Invoke one operation of a registered capability skill (a connected API service). Read operations run directly; write operations refuse without the owner\'s confirmation and say so.',
    {
      skillId: { type: 'string', description: 'The skill id from capability_skills_list.' },
      operationId: { type: 'string', description: 'The operation id from capability_skills_list.' },
      query: { type: 'string', description: 'Optional query string values as JSON object text, e.g. "{\\"per_page\\": 5}".' },
    },
    ['skillId', 'operationId']),
  tool('engine_route',
    'Hand a request to one of the operator engines and return what it says. decision = weigh a choice; crm = the CRM engine; codegen = build software; fabrication = design/make physical things; world = live world data (flights, places, cameras); connector = connected accounts; research = the deep research engine; create = make media and designs (art, game art, creative design); render = render a 3D mesh or scene; introspection = Kingmaker inspecting itself and its capabilities; guarded-mutation = propose a guarded change to Kingmaker\'s own state. Engines PROPOSE actions — they do not execute them from here; the owner approves at the console.',
    {
      route: { type: 'string', enum: [...ENGINE_ROUTES], description: 'Which engine to hand the request to.' },
      request: { type: 'string', description: 'The request in plain words, as the operator gave it.' },
    },
    ['route', 'request']),
  // K OFFICE (Phase 8, Slice 2): the office tool defined once in lib/k-office.mjs (K_OFFICE_TOOL)
  // and registered on the MCP layer in Slice 1 is adopted here so the LOCAL BRAIN can call the
  // office directly — same name, same view schema, same read-only payload (officeToolResult).
  // Staffing the office (mint/revoke) is Kingmaker's own act and is deliberately NOT a brain tool.
  tool('kingmaker_office',
    'Look at Kingmaker\'s K Office: the seats (each a deputy post bound to a real engine, with its capability scope and money rule) and the seat tokens currently minted, by state. Use it when the operator asks about the office, its seats, who is staffed, or what tokens are live. Read-only: it cannot mint, revoke, approve, or execute anything, and no seat executes trades — money seats produce proposals for the owner\'s approval only.',
    { view: { type: 'string', enum: ['seats', 'tokens'], description: 'Seats (the registry) or tokens (minted seat tokens by state). Default: seats.' } },
    []),
  // K OFFICE COMPANION (absorption test 1, activated 2026-10-29): the binary-identify tool is
  // defined once in the companion's home module (lib/binary-identify.mjs in the K Office repo),
  // registered in its COMPANION_TOOLS and handed to the host at companion load; adopted here so
  // the LOCAL BRAIN can call it directly — same name, same schema (the office brain-manifest
  // entry for binary:identify hashes this exact schema), executed against the installed add-on
  // copy. Read-only: the target file is never executed or modified.
  tool('kingmaker_binary_identify',
    'Identify one local binary file — format (ELF/PE/Mach-O), architecture, compiler and linker provenance, and whether a known packer (e.g. UPX) touched it — deterministically from the file\'s own bytes, for REA intake triage. Read-only: the target is never executed or modified, and every detection names the in-file evidence behind it.',
    { path: { type: 'string', description: 'Path of the local file to identify.' } },
    ['path']),
];

// ── calculate: a tiny recursive-descent evaluator. No eval(), no code execution — arithmetic only.
function evaluateArithmetic(expression: string): number {
  const src = String(expression ?? '').slice(0, 200);
  if (!/^[0-9+\-*/%^().\s]*$/.test(src)) throw new Error('expression contains characters that are not arithmetic');
  let pos = 0;
  const peek = (): string => src[pos] ?? '';
  // Whitespace is skipped at every token boundary: the manifest's own documented example
  // ("(17 + 25 + 42) * 3") is spaced, and a model emitting spaces must not break the parse
  // (the first cut skipped spaces only once, at the start, and failed its own example).
  const skipSpaces = (): void => { while (src[pos] === ' ') pos += 1; };
  const eat = (ch: string): boolean => { skipSpaces(); if (src[pos] === ch) { pos += 1; return true; } return false; };
  function parseExpr(): number {
    let value = parseTerm();
    for (;;) {
      if (eat('+')) value += parseTerm();
      else if (eat('-')) value -= parseTerm();
      else return value;
    }
  }
  function parseTerm(): number {
    let value = parseFactor();
    for (;;) {
      if (eat('*')) value *= parseFactor();
      else if (eat('/')) value /= parseFactor();
      else if (eat('%')) value %= parseFactor();
      else return value;
    }
  }
  function parseFactor(): number {
    let base = parseUnary();
    if (eat('^')) base = Math.pow(base, parseFactor());
    return base;
  }
  function parseUnary(): number {
    if (eat('-')) return -parseUnary();
    if (eat('+')) return parseUnary();
    if (eat('(')) { const value = parseExpr(); if (!eat(')')) throw new Error('missing closing parenthesis'); return value; }
    skipSpaces();
    const match = /^[0-9]*\.?[0-9]+/.exec(src.slice(pos));
    if (!match) throw new Error(`expected a number at position ${pos}`);
    pos += match[0].length;
    return Number(match[0]);
  }
  while (peek() === ' ') pos += 1;
  const value = parseExpr();
  if (src.slice(pos).trim() !== '') throw new Error(`unexpected trailing characters at position ${pos}`);
  if (!Number.isFinite(value)) throw new Error('the result is not a finite number');
  return value;
}

// ── K Office module loading (Slice 2): the office lives in the engine tree's .mjs line
// (lib/k-office.mjs, sibling of solomon/), not in this TS tree — the same cross-line reach the
// MCP layer already has in-process. Loaded lazily by dynamic import so a layout without lib/
// beside solomon/ fails only this tool, closed and named, never the bundle or the turn.
type KOfficeModule = typeof import('../../../../lib/k-office.mjs');
let kOfficeModule: KOfficeModule | null = null;
async function loadKOffice(): Promise<KOfficeModule> {
  if (kOfficeModule) return kOfficeModule;
  try {
    kOfficeModule = await import('../../../../lib/k-office.mjs');
  } catch {
    throw new Error('K Office is not reachable from this turn (the office module is not present in this layout)');
  }
  return kOfficeModule;
}

// ── K Office companion module loading (absorption test 1): the binary-identify engine lives in
// the K Office companion package, which reaches a machine as an INSTALLED ADD-ON — the add-on
// loader's layout (lib/addons.mjs): <addons root>/k-office/current.json names the version in
// force, the package files live under <version>/. Loaded lazily by dynamic import so a layout
// without the add-on fails only this tool, closed and named, never the bundle or the turn —
// the loadKOffice pattern, one surface over.
type BinaryIdentifyModule = {
  binaryIdentifyToolResult: (args: { path?: unknown }) => Promise<Record<string, unknown>>;
};
let binaryIdentifyModule: BinaryIdentifyModule | null = null;

/** The host's own state-dir rule (the same one the light runtime resolves its state with),
 *  + 'addons': the root the engine's add-on loader installs into. */
function defaultAddonsRoot(): string {
  const state = (process.env.KINGMAKER_STATE_DIR ?? '').trim()
    || (process.env.SOL_GHOST_HOME ?? '').trim()
    || join(homedir(), 'Library', 'Application Support', 'sol-ghost');
  return join(state, 'addons');
}

async function loadBinaryIdentify(addonsRoot: string): Promise<BinaryIdentifyModule> {
  if (binaryIdentifyModule) return binaryIdentifyModule;
  try {
    const idRoot = join(addonsRoot, 'k-office');
    const current = JSON.parse(await readFile(join(idRoot, 'current.json'), 'utf8')) as { version?: unknown };
    if (typeof current?.version !== 'string' || !current.version) throw new Error('no current add-on version recorded');
    const mod = (await import(pathToFileURL(join(idRoot, current.version, 'lib', 'binary-identify.mjs')).href)) as BinaryIdentifyModule;
    if (typeof mod?.binaryIdentifyToolResult !== 'function') throw new Error('the installed module does not export the identify tool');
    binaryIdentifyModule = mod;
    return mod;
  } catch {
    throw new Error('Binary identify is not reachable from this turn (the K Office add-on is not installed in this layout)');
  }
}

function workspacePath(root: string, name: string): string {
  const cleaned = String(name ?? '').trim();
  if (!cleaned || cleaned.includes('\0')) throw new Error('a file name is required');
  const target = resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + sep)) throw new Error('that path is outside the owner workspace');
  return target;
}

export function buildBrainToolBundle(ctx: BrainToolContext): BrainToolBundle {
  const workspaceDir = ctx.workspaceDir ?? join(getDataRoot(), 'brain-workspace');
  const calls: BrainToolCall[] = [];

  async function run(name: string, args: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'calculate': {
        const value = evaluateArithmetic(String(args.expression ?? ''));
        return `${String(args.expression)} = ${Number.isInteger(value) ? value : Math.round(value * 1e10) / 1e10}`;
      }
      case 'current_time':
        return `It is ${new Date().toLocaleString()} (${new Date().toISOString()}).`;
      case 'write_file': {
        const target = workspacePath(workspaceDir, String(args.name ?? ''));
        const content = String(args.content ?? '');
        if (content.length > 100_000) throw new Error('content is too large for one file write (100,000 characters max)');
        await mkdir(join(target, '..'), { recursive: true });
        await writeFile(target, content, 'utf8');
        return `Wrote ${content.length} characters to ${target}.`;
      }
      case 'read_file': {
        const target = workspacePath(workspaceDir, String(args.name ?? ''));
        const text = await readFile(target, 'utf8');
        return text.slice(0, 20_000);
      }
      case 'list_files': {
        await mkdir(workspaceDir, { recursive: true });
        const entries = await readdir(workspaceDir, { withFileTypes: true });
        const names = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
        return names.length ? `Files in the owner workspace: ${names.join(', ')}` : 'The owner workspace is empty.';
      }
      case 'web_search': {
        const result = await searchWeb(String(args.query ?? ''), {});
        const hits = (result as { results?: Array<{ title?: string; url?: string; snippet?: string }> }).results ?? [];
        if (!hits.length) return `No web results for "${String(args.query ?? '')}".`;
        return hits.slice(0, 5).map((h, i) => `${i + 1}. ${h.title ?? ''} — ${h.url ?? ''}\n${h.snippet ?? ''}`).join('\n');
      }
      case 'capability_skills_list': {
        const skills = listCapabilitySkills(ctx.tenantId) as Array<{ id: string; status?: string; manifest?: { name?: string; operations?: Array<{ operationId: string; mode?: string }> } }>;
        if (!skills.length) return 'No capability skills are registered for this owner.';
        return skills.map((s) => `${s.id} (${s.manifest?.name ?? 'unnamed'}, ${s.status ?? 'unknown'}): operations ${(s.manifest?.operations ?? []).map((o) => `${o.operationId}${o.mode ? ` [${o.mode}]` : ''}`).join(', ')}`).join('\n');
      }
      case 'capability_skill_invoke': {
        let query: Record<string, string | number | boolean> | undefined;
        if (typeof args.query === 'string' && args.query.trim()) {
          try { query = JSON.parse(args.query) as Record<string, string | number | boolean>; } catch { throw new Error('query must be JSON object text'); }
        }
        const out: unknown = await invokeCapabilitySkill({ tenantId: ctx.tenantId, skillId: String(args.skillId ?? ''), operationId: String(args.operationId ?? ''), ...(query ? { query } : {}) });
        return (typeof out === 'string' ? out : JSON.stringify(out) ?? '').slice(0, 20_000);
      }
      case 'kingmaker_office': {
        const view = args.view === 'tokens' ? 'tokens' : 'seats';
        const office = await loadKOffice();
        const store = office.openOfficeStore(ctx.officeDir ?? office.defaultOfficeDir());
        const out = office.officeToolResult({ view }, store);
        return JSON.stringify(out).slice(0, 20_000);
      }
      case 'kingmaker_binary_identify': {
        const identify = await loadBinaryIdentify(ctx.addonsRoot ?? defaultAddonsRoot());
        const out = await identify.binaryIdentifyToolResult({ path: String(args.path ?? '') });
        return JSON.stringify(out).slice(0, 20_000);
      }
      case 'engine_route': {
        const route = String(args.route ?? '');
        if (!(ENGINE_ROUTES as readonly string[]).includes(route)) throw new Error(`unknown engine route "${route}"`);
        if (!ctx.planRoute) throw new Error('the engines are not reachable from this turn');
        return (await ctx.planRoute(route, String(args.request ?? ''))).slice(0, 20_000);
      }
      default:
        throw new Error(`unknown tool "${name}"`);
    }
  }

  return {
    tools: BRAIN_TOOL_MANIFEST,
    calls,
    async execute(name, args) {
      let result: string;
      let ok = true;
      try {
        result = await run(name, args ?? {});
      } catch (error) {
        ok = false;
        result = `Tool ${name} failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      calls.push({ name, args: args ?? {}, result: result.slice(0, 2_000), ok });
      logger.audit('brain-tools', `Brain tool call: ${name}`, { conversationId: ctx.conversationId ?? '', tool: name, ok, args: JSON.stringify(args ?? {}).slice(0, 500), resultPreview: result.slice(0, 300) });
      return result;
    },
  };
}
