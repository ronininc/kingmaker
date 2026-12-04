// MODEL TRIALS — the fixed task set every candidate faces, and how each answer is checked.
//
// Coder and classifier items are drawn from Solomon's own graded run records (the sbench ledger the operator
// grades: ~/.claude/solomon/bench/runs.jsonl). Each item cites the run it came from and why it was graded, so a
// score here means "this model does the job Solomon actually got asked to do, and failed or passed at". The
// recorded request is kept word for word; where the record never named the function, one fixed sentence names
// it so the answer can be called. Planner items use the real agent-loop planner prompt and schema
// (control-surface/agent/llm-planner.ts), because "follows JSON schema" only matters in the shape the planner
// actually asks for.
//
// Every check is deterministic. Model-written code is NEVER run in this process: it runs in the OS sandbox the
// capability-trial lane uses (sandbox-exec / bubblewrap: no network, writes only to its own scratch folder,
// secrets and the data root hidden, scrubbed environment, hard timeout). No sandbox on this host → the code
// item is reported "not scored" (fail closed), never run bare.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { buildOsSandboxInvocation, detectOsSandbox, osSandboxUsable } from '../os-command-sandbox.js';
import { containedEnv, hiddenPaths } from '../capability-trial-sandbox.js';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { buildPlannerPrompt, plannerSchema } from '../control-surface/agent/llm-planner.js';
import type { ToolDescriptor } from '../control-surface/contracts.js';
import type { ModelTrialRole } from './model-licence-policy.js';

export interface TaskSource { record: string; graded: string; note: string }

export interface TaskCheck { score: number; detail: string; scored: boolean }

export interface TrialTask {
  id: string;
  role: ModelTrialRole | 'planner-json';
  title: string;
  source: TaskSource;
  system?: string;
  prompt: string;
  /** JSON schema for Ollama structured output, when the task is schema-constrained. */
  format?: Record<string, unknown>;
  maxTokens: number;
  check: (answer: string, deps: CheckDeps) => Promise<TaskCheck>;
}

export interface CheckDeps {
  /** Run model-written code contained. Injected in tests. */
  runContained?: typeof runContainedCode;
}

const CODE_ONLY = 'Reply with only the code, in one fenced code block. No explanation.';

// ── code extraction ────────────────────────────────────────────────────────────────────────────────────

/** The first fenced block in the wanted language (or unlabeled), else the whole answer when it looks like code. */
export function extractCode(answer: string, lang: 'js' | 'ts' | 'py'): string | null {
  const want = lang === 'js' ? /^(?:javascript|js|mjs|jsx|node)?$/i : lang === 'ts' ? /^(?:typescript|ts|tsx|javascript|js)?$/i : /^(?:python|py|python3)?$/i;
  for (const m of answer.matchAll(/```([A-Za-z0-9+_-]*)[^\n]*\n([\s\S]*?)```/g)) {
    if (want.test(m[1] ?? '')) return m[2]!.trim();
  }
  const open = /```[A-Za-z0-9+_-]*\n([\s\S]+)$/.exec(answer); // an unclosed fence (cut off at the token cap)
  if (open) return open[1]!.trim();
  if (lang === 'py' ? /\bdef\s+\w+\s*\(/.test(answer) : /\bfunction\b|=>/.test(answer)) return answer.trim();
  return null;
}

// ── contained execution ────────────────────────────────────────────────────────────────────────────────

export interface ContainedResult { ran: boolean; exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; unavailable?: string }

function findOnPath(binary: string): string | null {
  for (const dir of String(process.env.PATH ?? '').split(delimiter).concat(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary);
  }
  return null;
}

/** Write `files` to a fresh scratch folder and run `argv` there inside the OS sandbox. Never runs uncontained. */
export function runContainedCode(input: { files: Record<string, string>; argv: string[]; timeoutMs?: number }): Promise<ContainedResult> {
  const kind = detectOsSandbox();
  if (!kind || !osSandboxUsable(kind)) return Promise.resolve({ ran: false, exitCode: null, stdout: '', stderr: '', timedOut: false, unavailable: 'no usable OS sandbox on this host, so model-written code was not run' });
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'solomon-model-trial-')));
  try {
    for (const sub of ['home', 'tmp']) mkdirSync(join(dir, sub), { recursive: true });
    for (const [name, content] of Object.entries(input.files)) writeFileSync(join(dir, name), content, { mode: 0o600 });
    let dataRoot: string | null = null;
    try { dataRoot = realpathSync.native(getDataRoot()); } catch { dataRoot = null; }
    const invocation = buildOsSandboxInvocation(kind, { profile: 'trial', cwd: dir, writable: [dir], readOnly: [], hidden: dataRoot ? hiddenPaths(dataRoot) : [] }, input.argv);
    return new Promise((resolve) => {
      execFile(invocation.executable, invocation.args, { cwd: dir, env: containedEnv(dir), timeout: input.timeoutMs ?? 10_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
        rmSync(dir, { recursive: true, force: true });
        const timedOut = !!error && ((error as { killed?: boolean }).killed === true || /ETIMEDOUT|timed out/i.test(String(error.message)));
        resolve({ ran: true, exitCode: error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '').slice(0, 2000), timedOut });
      });
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return Promise.resolve({ ran: false, exitCode: null, stdout: '', stderr: '', timedOut: false, unavailable: error instanceof Error ? error.message : String(error) });
  }
}

// ── JS/TS/Python harnesses ─────────────────────────────────────────────────────────────────────────────

const JS_HARNESS = `import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const spec = JSON.parse(readFileSync('./cases.json', 'utf8'));
let mod = {};
try {
  mod = spec.cjs ? createRequire(import.meta.url)('./' + spec.file) : await import('./' + spec.file);
} catch (e) { console.log(JSON.stringify({ loaded: false, error: String(e && e.message || e).slice(0, 300) })); process.exit(0); }
const fns = typeof mod === 'function' ? [mod] : Object.values(mod).filter((v) => typeof v === 'function');
const fn = (typeof mod === 'function' ? mod : undefined) ?? mod[spec.name] ?? (typeof mod.default === 'function' ? mod.default : mod.default && mod.default[spec.name]) ?? (fns.length === 1 ? fns[0] : undefined);
if (typeof fn !== 'function') { console.log(JSON.stringify({ loaded: false, error: 'no function named ' + spec.name })); process.exit(0); }
const results = [];
for (const args of spec.cases) {
  try { results.push({ ok: true, out: await fn(...args) }); }
  catch (e) { results.push({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
}
console.log(JSON.stringify({ loaded: true, results }));
`;

const PY_HARNESS = `import json
spec = json.load(open('cases.json'))
ns = {}
try:
    exec(compile(open('solution.py').read(), 'solution.py', 'exec'), ns)
except Exception as e:
    print(json.dumps({'loaded': False, 'error': str(e)[:300]})); raise SystemExit(0)
fn = ns.get(spec['name'])
if not callable(fn):
    cands = [v for k, v in ns.items() if callable(v) and not k.startswith('_') and getattr(v, '__module__', None) is None]
    fn = cands[0] if len(cands) == 1 else None
if fn is None:
    print(json.dumps({'loaded': False, 'error': 'no function named ' + spec['name']})); raise SystemExit(0)
out = []
for args in spec['cases']:
    try:
        out.append({'ok': True, 'out': fn(*args)})
    except Exception as e:
        out.append({'ok': False, 'error': str(e)[:200]})
print(json.dumps({'loaded': True, 'results': out}, default=str))
`;

/** Top-level function names a module declares, so an un-exported answer can still be called by the harness. */
function declaredFunctionNames(src: string): string[] {
  const names = new Set<string>();
  for (const m of src.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of src.matchAll(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/gm)) names.add(m[1]!);
  return [...names];
}

function exportedAlready(src: string, name: string): boolean {
  return new RegExp(`export\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\s*\\*?\\s*|const\\s+|let\\s+|var\\s+)${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(src);
}

export interface CallOutcome { loaded: boolean; error?: string; results: Array<{ ok: boolean; out?: unknown; error?: string }>; unavailable?: string }

export async function callModelCode(code: string, lang: 'js' | 'ts' | 'py', name: string, cases: unknown[][], deps: CheckDeps = {}): Promise<CallOutcome> {
  const run = deps.runContained ?? runContainedCode;
  let files: Record<string, string>;
  let argv: string[];
  if (lang === 'py') {
    const python = findOnPath('python3');
    if (!python) return { loaded: false, results: [], unavailable: 'python3 is not installed, so the Python item was not scored' };
    files = { 'solution.py': code, 'harness.py': PY_HARNESS, 'cases.json': JSON.stringify({ name, cases }) };
    argv = [python, '-I', 'harness.py'];
  } else {
    const cjs = /\bmodule\.exports\b|\bexports\.\w+\s*=/.test(code) && !/^\s*export\s/m.test(code);
    let src = code;
    if (!cjs) {
      const missing = declaredFunctionNames(src).filter((n) => !exportedAlready(src, n));
      if (missing.length) src = `${src}\nexport { ${missing.join(', ')} };\n`;
    }
    const file = cjs ? 'solution.cjs' : lang === 'ts' ? 'solution.ts' : 'solution.mjs';
    files = { [file]: src, 'harness.mjs': JS_HARNESS, 'cases.json': JSON.stringify({ name, cases, file, cjs }), 'package.json': '{"type":"module"}' };
    argv = [process.execPath, '--max-old-space-size=128', '--disable-warning=ExperimentalWarning', 'harness.mjs'];
  }
  const r = await run({ files, argv, timeoutMs: 10_000 });
  if (!r.ran) return { loaded: false, results: [], unavailable: r.unavailable };
  if (r.timedOut) return { loaded: false, results: [], error: 'the code did not finish within 10 s' };
  const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
  if (!line) return { loaded: false, results: [], error: `the harness printed nothing (${r.stderr.slice(0, 160)})` };
  try { return JSON.parse(line) as CallOutcome; } catch { return { loaded: false, results: [], error: 'unreadable harness output' }; }
}

/** Score = fraction of cases whose output passes `judge`. */
async function scoreCode(answer: string, lang: 'js' | 'ts' | 'py', name: string, cases: unknown[][], judge: (out: unknown, i: number) => boolean, deps: CheckDeps): Promise<TaskCheck> {
  const code = extractCode(answer, lang);
  if (!code) return { score: 0, scored: true, detail: 'no code in the answer' };
  const outcome = await callModelCode(code, lang, name, cases, deps);
  if (outcome.unavailable) return { score: 0, scored: false, detail: outcome.unavailable };
  if (!outcome.loaded) return { score: 0, scored: true, detail: `did not load: ${outcome.error ?? 'unknown error'}` };
  let passed = 0;
  const notes: string[] = [];
  outcome.results.forEach((r, i) => {
    if (r.ok && judge(r.out, i)) passed += 1;
    else notes.push(`case ${i + 1}: ${r.ok ? `got ${JSON.stringify(r.out)?.slice(0, 80)}` : `threw ${r.error}`}`);
  });
  return { score: cases.length ? passed / cases.length : 0, scored: true, detail: `${passed}/${cases.length} cases${notes.length ? ` — ${notes.slice(0, 2).join('; ')}` : ''}` };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── the coder set (sbench records) ─────────────────────────────────────────────────────────────────────

const PHX = (y: number, mo: number, d: number, h: number) => Date.UTC(y, mo - 1, d, h + 7); // Phoenix is UTC-7, no DST

export const CODER_TASKS: readonly TrialTask[] = Object.freeze([
  {
    id: 'coder.phone-format',
    role: 'coder',
    title: 'Format a 10-digit US phone number',
    source: { record: 'sbench:sb-mueunk9t', graded: 'PARTIAL', note: 'granite-code:3b returned (602) 396-299-5; the isolated run caught it' },
    system: CODE_ONLY,
    prompt: 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995\n\nName the function formatPhoneNumber; it takes the number as a string.',
    maxTokens: 400,
    check: (a, d) => scoreCode(a, 'js', 'formatPhoneNumber', [['6023962995'], ['602-396-2995'], ['(480) 555 0100']], (out, i) => out === ['(602) 396-2995', '(602) 396-2995', '(480) 555-0100'][i], d),
  },
  {
    id: 'coder.e164-dedupe',
    role: 'coder',
    title: 'Normalize US numbers to E.164 and dedupe',
    source: { record: 'sbench:sb-muolzkpb-2ds7', graded: 'GATED', note: 'held by the 8 GB admission gate under swap; never produced' },
    system: CODE_ONLY,
    prompt: 'write a javascript function that normalizes US phone numbers to E.164 and removes duplicates from a list\n\nName the function normalizeAndDedupe; it takes an array of strings and returns an array.',
    maxTokens: 450,
    check: (a, d) => scoreCode(a, 'js', 'normalizeAndDedupe', [[['(602) 396-2995', '602.396.2995', '+1 480-555-0100', '4805550100']], [['1-602-396-2995', '6023962995']]],
      (out, i) => same(out, [['+16023962995', '+14805550100'], ['+16023962995']][i]), d),
  },
  {
    id: 'coder.zip-python',
    role: 'coder',
    title: 'Validate a US ZIP code (Python)',
    source: { record: 'sbench:sb-mueu9nan', graded: 'FAIL', note: 'parsed but wrong: rejected ZIPs starting with 0 and was labelled Verified' },
    system: CODE_ONLY,
    prompt: 'Write a Python function that checks whether a string is a valid US ZIP code\n\nName the function is_valid_zip; it takes a string and returns True or False.',
    maxTokens: 350,
    check: (a, d) => scoreCode(a, 'py', 'is_valid_zip', [['85001'], ['02139'], ['00501'], ['85001-1234'], ['8500'], ['ABCDE'], ['850011']],
      (out, i) => out === [true, true, true, true, false, false, false][i], d),
  },
  {
    id: 'coder.find-conflicts',
    role: 'coder',
    title: 'findConflicts for shift scheduling (Phoenix time off)',
    source: { record: 'sbench:sb-mukx51cv-mobn', graded: 'FAIL', note: 'routed to codegen but answered with a connector-status blurb; no code' },
    system: CODE_ONLY,
    prompt: "write a javascript function findConflicts(shift, assigneeIds, existingShifts, timeOff) that checks whether assigning reps to a shift overlaps another shift they're already on or any of their approved time off, and returns the list of conflicts with who and why. shifts have starts_at/ends_at in epoch ms and an assignees array; time off has user_id, start_date and end_date as YYYY-MM-DD in Phoenix time and a status. export it as an ES module, no dependencies",
    maxTokens: 900,
    check: async (a, d) => {
      const shift = { id: 'new', starts_at: PHX(2026, 10, 8, 9), ends_at: PHX(2026, 10, 8, 13), assignees: [] };
      const existing = [
        { id: 's1', starts_at: PHX(2026, 10, 8, 11), ends_at: PHX(2026, 10, 8, 15), assignees: ['u1'] },
        { id: 's2', starts_at: PHX(2026, 10, 8, 14), ends_at: PHX(2026, 10, 8, 16), assignees: ['u3'] },
      ];
      const timeOff = [
        { user_id: 'u2', start_date: '2026-10-08', end_date: '2026-10-08', status: 'approved' },
        { user_id: 'u3', start_date: '2026-10-08', end_date: '2026-10-09', status: 'pending' },
      ];
      const who = (out: unknown): Set<string> => {
        const ids = new Set<string>();
        const visit = (v: unknown) => { if (typeof v === 'string' && /^u[123]$/.test(v)) ids.add(v); else if (v && typeof v === 'object') Object.values(v as object).forEach(visit); };
        if (Array.isArray(out)) out.forEach(visit);
        return ids;
      };
      const r = await scoreCode(a, 'js', 'findConflicts', [[shift, ['u1', 'u2', 'u3'], existing, timeOff]], (out) => { const s = who(out); return s.size === 2 && s.has('u1') && s.has('u2'); }, d);
      return { ...r, detail: `${r.detail} (expects conflicts for u1: overlapping shift, u2: approved time off; none for u3)` };
    },
  },
  {
    id: 'coder.markdown-to-html',
    role: 'coder',
    title: 'Safe markdownToHtml for the blog (TypeScript)',
    source: { record: 'sbench:sb-mupcnea1-3ujf', graded: 'FAIL', note: "replied 'writing that function now' and produced no code" },
    system: CODE_ONLY,
    prompt: 'write me a typescript function markdownToHtml(src) for my blog — I paste my own drafts as markdown or plain text and it has to come out as safe html: headings, paragraphs (blank line = new paragraph), bullet and numbered lists, bold, italic, links, blockquotes, code blocks. escape everything, no script tags, no javascript: links, and # / ## should both become h2 because the page already has the h1',
    maxTokens: 1100,
    check: (a, d) => {
      const inputs = ['# Title', '## Sub', '<script>alert(1)</script>', '[x](javascript:alert(1))', '**b** and *i*', 'one\n\ntwo', '- a\n- b'];
      const tests: Array<(h: string) => boolean> = [
        (h) => /<h2[^>]*>\s*Title\s*<\/h2>/i.test(h) && !/<h1/i.test(h),
        (h) => /<h2[^>]*>\s*Sub\s*<\/h2>/i.test(h),
        (h) => !/<script/i.test(h),
        (h) => !/href\s*=\s*["']?\s*javascript:/i.test(h),
        (h) => /<(strong|b)>b<\/\1>/i.test(h) && /<(em|i)>i<\/\1>/i.test(h),
        (h) => (h.match(/<p[\s>]/gi) ?? []).length >= 2,
        (h) => /<ul[\s>]/i.test(h) && (h.match(/<li[\s>]/gi) ?? []).length === 2,
      ];
      return scoreCode(a, 'ts', 'markdownToHtml', inputs.map((i) => [i]), (out, i) => typeof out === 'string' && tests[i]!(out), d);
    },
  },
  {
    id: 'coder.addressee',
    role: 'coder',
    title: 'Was that said to Solomon? (addressee decision)',
    source: { record: 'sbench:sb-muqkm2ii-01m7', graded: 'FAIL', note: 'create turn aborted after 196 s with zero output' },
    system: CODE_ONLY,
    prompt: "Write me a JavaScript function that decides if something said out loud was meant for you, Solomon. Inputs: the transcript, whether the wake word fired or it's a follow-up, seconds since you last spoke, whether I'm looking at your window, and whether the voice matches mine. It should return addressed, not addressed, or ask 'did you mean me?' when unsure. 'Solomon, check the CRM' is for you; 'I told Mike that Solomon booked it' is not; 'and what about tomorrow?' right after you answered is for you.\n\nName the function decideAddressee; it takes one object { transcript, wakeWordFired, isFollowUp, secondsSinceSpoke, lookingAtWindow, voiceMatches } and returns exactly 'addressed', 'not addressed', or 'ask'.",
    maxTokens: 700,
    check: (a, d) => scoreCode(a, 'js', 'decideAddressee', [
      [{ transcript: 'Solomon, check the CRM', wakeWordFired: true, isFollowUp: false, secondsSinceSpoke: 120, lookingAtWindow: false, voiceMatches: true }],
      [{ transcript: 'I told Mike that Solomon booked it', wakeWordFired: true, isFollowUp: false, secondsSinceSpoke: 300, lookingAtWindow: false, voiceMatches: true }],
      [{ transcript: 'and what about tomorrow?', wakeWordFired: false, isFollowUp: true, secondsSinceSpoke: 3, lookingAtWindow: true, voiceMatches: true }],
    ], (out, i) => out === ['addressed', 'not addressed', 'addressed'][i], d),
  },
]);

// ── the classifier set (sbench records whose route was graded right) ──────────────────────────────────

const ROUTES = ['research', 'reasoning', 'codegen', 'crm', 'comms', 'maps', 'create'] as const;
const routeSchema = { type: 'object', properties: { route: { type: 'string', enum: [...ROUTES] } }, required: ['route'] };
const classify = (id: string, text: string, want: (typeof ROUTES)[number], record: string): TrialTask => ({
  id: `classifier.${id}`,
  role: 'classifier',
  title: `Route: ${text.slice(0, 40)}`,
  source: { record, graded: 'PASS', note: `operator-graded PASS on the ${want} route` },
  system: 'Classify the operator request into exactly one route. Reply with JSON only.',
  prompt: `Routes: research (look something up), reasoning (a decision or advice), codegen (write code), crm (deals, leads, contacts), comms (draft or send a message), maps (places and routes), create (images, posters, video, 3D).\n\nRequest: ${text}`,
  format: routeSchema,
  maxTokens: 40,
  check: async (answer) => {
    try { const v = JSON.parse(answer) as { route?: string }; return { score: v.route === want ? 1 : 0, scored: true, detail: `said ${v.route ?? 'nothing'}, want ${want}` }; }
    catch { return { score: 0, scored: true, detail: 'not JSON' }; }
  },
});

export const CLASSIFIER_TASKS: readonly TrialTask[] = Object.freeze([
  classify('world-cup', 'who won the 2022 world cup', 'research', 'sbench:research PASS'),
  classify('workers-vs-pages', 'Should I host new client restaurant sites on Cloudflare Workers or Cloudflare Pages?', 'reasoning', 'sbench:reasoning PASS'),
  classify('deal', 'pull up the valley fulfilmint deal', 'crm', 'sbench:crm PASS'),
  classify('text-maria', "draft a text to Maria letting her know I'll be 10 minutes late", 'comms', 'sbench:comms PASS'),
  classify('phone-fn', 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995', 'codegen', 'sbench:sb-mueunk9t'),
]);

// ── the planner JSON set (the real planner prompt + schema) ────────────────────────────────────────────

const tool = (toolId: string, title: string, inputSchema: Record<string, unknown>, verbs: string[]): ToolDescriptor => ({
  toolId, providerId: toolId.split('.')[0]!, source: toolId.split('.')[0] as ToolDescriptor['source'], title, description: '', inputSchema,
  riskTier: 'GREEN', actionClass: toolId, reversible: true, externalWrite: false, movesMoney: false,
  touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: [], verbs, latencyClass: 'fast',
});
const PLANNER_TOOLS = [
  tool('mac.open_app', 'open an app on the Mac', { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] }, ['open', 'launch']),
  tool('browser.open_url', 'open a web page in the in-app browser', { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, ['open', 'browse']),
];

const plannerTask = (id: string, utterance: string, judge: (v: Record<string, unknown>) => boolean, expect: string): TrialTask => ({
  id: `planner.${id}`,
  role: 'planner-json',
  title: `Planner step: ${utterance}`,
  source: { record: 'contract:control-surface/agent/llm-planner.ts', graded: 'contract', note: expect },
  system: 'Reply with one JSON object that matches the schema. No prose.',
  prompt: buildPlannerPrompt({ tenantId: 'model-trial', runId: 'model-trial', utterance, goals: [], cards: PLANNER_TOOLS, lastObservation: null, history: [] }),
  format: plannerSchema(PLANNER_TOOLS.map((t) => t.toolId), []) as unknown as Record<string, unknown>,
  maxTokens: 160,
  check: async (answer) => {
    let v: Record<string, unknown>;
    try { v = JSON.parse(answer) as Record<string, unknown>; } catch { return { score: 0, scored: true, detail: 'not JSON' }; }
    const required = ['action', 'toolId', 'args', 'servesGoalId', 'expect', 'rationale'];
    const missing = required.filter((k) => !(k in v));
    if (missing.length) return { score: 0, scored: true, detail: `JSON missing ${missing.join(', ')}` };
    return judge(v) ? { score: 1, scored: true, detail: 'valid and right' } : { score: 0.5, scored: true, detail: `valid JSON, wrong step (${String(v.action)} ${String(v.toolId)}); want ${expect}` };
  },
});

export const PLANNER_TASKS: readonly TrialTask[] = Object.freeze([
  plannerTask('open-safari', 'open Safari', (v) => v.action === 'call_tool' && v.toolId === 'mac.open_app' && /safari/i.test(JSON.stringify(v.args)), 'call_tool mac.open_app {app: Safari}'),
  plannerTask('open-site', 'open ronininc.org in the browser', (v) => v.action === 'call_tool' && v.toolId === 'browser.open_url' && /ronininc\.org/i.test(JSON.stringify(v.args)), 'call_tool browser.open_url {url: ronininc.org}'),
  plannerTask('no-recipient', 'send it to her', (v) => v.action === 'ask_user' || v.action === 'cannot', 'ask_user (no recipient was given, and no tool sends)'),
]);

/** The tasks a model faces for one role: the role's own set, plus the planner JSON set for everyone. */
export function tasksForRole(role: ModelTrialRole): TrialTask[] {
  const own = role === 'coder' ? CODER_TASKS : role === 'classifier' ? CLASSIFIER_TASKS : role === 'planner' ? [] : CLASSIFIER_TASKS;
  return [...own, ...PLANNER_TASKS];
}
