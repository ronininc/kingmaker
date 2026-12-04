/**
 * Solomon UNIVERSAL BUILDER — deterministic stack selection (SOLOMON_UNIVERSAL_BUILDER.md §3.2).
 *
 * Pure and deterministic: the same request + constraints always yield the same ranked choice and
 * the same reasons. Precedence, strongest signal first:
 *
 *   1. an explicit stack constraint from the operator                    → source EXPLICIT_CONSTRAINT
 *   2. the existing repo's manifest files (go.mod, Cargo.toml, ...)      → source REPO_MANIFEST
 *   3. a language the request names ("in Python", "a Go service", ...)  → source LANGUAGE_MENTION
 *   4. the output shape ("a landing page" → static site)                 → source SHAPE
 *   5. nothing decisive → the light default (node-js)                    → source DEFAULT
 *
 * A language mention is STRONG (+200, e.g. "in Python", "a Go service") or WEAK (+50, a word that
 * is also an everyday word or a brand: "python" the snake, "Grab and Go"); see MENTIONS.
 *
 * The choice is ADVISORY — `requiresConfirmation: true`, and the universal builder will not build
 * on it until the operator confirms a stack (§3.3 — never silently commit to a stack) — whenever it
 * is a DEFAULT or SHAPE guess, the request clearly names more than one language, the winning
 * language rests only on a WEAK mention, or a named language conflicts with a static-page shape. The 8GB constraint demotes heavy
 * compilers when the choice is Solomon's, and is stated as a reason when the operator chose one.
 * Internet research (§3.2's grounding) is NOT done here — this layer only reports what it saw.
 */

import { existsSync, readdirSync } from 'node:fs';
import { TARGET_STACKS, STACK_IDS, isStackId, type StackId, type ToolchainProbe } from './target-stack.js';

export type SelectionSource = 'EXPLICIT_CONSTRAINT' | 'REPO_MANIFEST' | 'LANGUAGE_MENTION' | 'SHAPE' | 'DEFAULT';

export interface StackSelectionInput {
  request: string;
  constraints?: {
    /** Operator-chosen stack: always wins. */
    stack?: StackId;
    /** Files at the root of an existing repo (names only), or… */
    repoFiles?: string[];
    /** …a directory to list them from. */
    repoPath?: string;
    /** The 8GB box: demote heavy compilers when Solomon is choosing. */
    lowMemory?: boolean;
  };
  /** Optional probe results; an absent toolchain is reported as a reason (it never flips the choice silently). */
  toolchains?: Partial<Record<StackId, ToolchainProbe>>;
}

export interface StackCandidate {
  stack: StackId;
  score: number;
  reasons: string[];
}

export interface StackSelection {
  stack: StackId;
  source: SelectionSource;
  reasons: string[];
  /** TRUE when the choice is a guess (DEFAULT / SHAPE / weak mention) or conflicted (two languages, language vs shape). */
  requiresConfirmation: boolean;
  ambiguous: boolean;
  candidates: StackCandidate[];
  toolchainPresent: boolean | null;
}

const MANIFESTS: Array<{ file: string; stack: StackId; note: string }> = [
  { file: 'Cargo.toml', stack: 'rust', note: 'Cargo.toml at the repo root' },
  { file: 'go.mod', stack: 'go', note: 'go.mod at the repo root' },
  { file: 'pyproject.toml', stack: 'python', note: 'pyproject.toml at the repo root' },
  { file: 'requirements.txt', stack: 'python', note: 'requirements.txt at the repo root' },
  { file: 'setup.py', stack: 'python', note: 'setup.py at the repo root' },
  { file: 'tsconfig.json', stack: 'node-ts', note: 'tsconfig.json at the repo root' },
  { file: 'package.json', stack: 'node-js', note: 'package.json at the repo root' },
];

/**
 * Language mentions, in two strengths.
 *
 *   STRONG — phrasing that only means the language: "in Python", "a Go service", "golang",
 *            "TypeScript", "a Rust crate", a source file name, a language list ("Python or Go").
 *            Worth +200: it outranks the output shape, and alone it needs no confirmation.
 *   WEAK   — a single ambiguous token that is also an everyday word or a brand: "python" (a snake),
 *            "rust" (on a car), "node", "flask", "pandas", "Go" mid-sentence ("Grab and Go"),
 *            "Go app" ("Pokémon Go app"). Worth only +50 — below the output shape — and a
 *            choice resting on it always needs the operator's confirmation.
 *
 * Deliberately NOT mentions at all: bare "crate" (a dog crate), bare "express" (Express Car Wash),
 * "cargo" (freight), "go" as a verb or inside a hyphenated / "and"-joined compound ("Go-Kart",
 * "on-the-go", "grab-and-go", "Grab and Go"), and a `.py` / `.rs` inside a URL, an e-mail address or
 * a multi-label hostname (`hotelasuncion.com.py`).
 *
 * Only ever WEAK: a bare `name.py` / `name.rs` (a Paraguayan / Serbian domain as often as a file —
 * `kafana.rs`; a path, a snake_case or conventional stem, or backticks make it strong), a
 * capitalised language name followed by another capitalised non-technical word (a business name:
 * "with Go Fund Me", "Rust Service Center", "Nodejs Plumbing LLC"), and "python class" (a lesson
 * as often as code).
 */
type Strength = 'strong' | 'weak';

const LANGUAGE_NAMES = String.raw`(?:python|rust|go|golang|typescript|javascript|node(?:\.?js)?|java|kotlin|swift|ruby|php|c\+\+|c#|elixir|scala|haskell|zig)`;
/** "Python or Go", "Go vs Rust", "Rust, Go" — a language named next to another language. */
const LANGUAGE_LIST = new RegExp(String.raw`(?<![\w-])${LANGUAGE_NAMES}\s*(?:,|/|\bor\b|\band\b|\bvs\.?|\bversus\b)\s*${LANGUAGE_NAMES}(?![\w-])`, 'gi');
/** Which languages a language list names. "Go" in a list must be capitalised or "golang" (never the verb). */
function listedLanguages(text: string): Set<StackId> {
  const out = new Set<StackId>();
  for (const m of text.matchAll(LANGUAGE_LIST)) {
    const phrase = m[0];
    if (/python/i.test(phrase)) out.add('python');
    if (/rust/i.test(phrase)) out.add('rust');
    if (/(?<![\w-])(?:Go|GO|golang)(?![\w-])/.test(phrase)) out.add('go');
    if (/typescript/i.test(phrase)) out.add('node-ts');
    if (/javascript|node/i.test(phrase)) out.add('node-js');
  }
  return out;
}

/** "go" as a standalone word: not inside a hyphenated compound ("Go-Kart", "on-the-go") and not "Grab and Go". */
const NOT_A_COMPOUND = String.raw`(?<![\w-])(?<!(?:\band|\bn'|&|\bto|\bon the)\s+)`;
const GO_WORD = String.raw`${NOT_A_COMPOUND}go(?![\w-])`;
const GO_WORD_CAP = String.raw`${NOT_A_COMPOUND}Go(?![\w-])`;

interface MentionRule {
  stack: StackId;
  label: string;
  strong: RegExp[];
  weak: RegExp[];
  /** A source-file extension that is also a country domain (.py Paraguay, .rs Serbia): see sourceFileMention. */
  fileExtension?: 'py' | 'rs';
}

/**
 * URLs, e-mail addresses and multi-label hostnames (`hotelasuncion.com.py`): a `.py` / `.rs` inside them is
 * a domain, never a source file, so they are removed before file names are looked for.
 */
const HOSTLIKE = /\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\S+@\S+|\b[\w-]+(?:\.[\w-]+)+\.(?:py|rs)\b/gi;
/** Stems that name a source file far more often than a business (`main.rs`, `setup.py`, `test_x.py`). */
const SOURCE_STEMS = /^(?:main|lib|mod|app|setup|manage|index|server|utils?|helpers?|cli|conftest|build|config|settings|models?|views?|routes?|tests?)$/i;

/**
 * A `.py` / `.rs` file name. STRONG only in a source-file context — a path (`src/lib.rs`), a
 * snake_case or conventional stem (`word_count.py`, `main.rs`), or `code` backticks; a bare
 * `kafana.rs` is as likely a Serbian domain, so it is only WEAK; hostnames never count.
 */
function sourceFileMention(text: string, ext: 'py' | 'rs'): Strength | null {
  const cleaned = text.replace(HOSTLIKE, ' ');
  let found: Strength | null = null;
  for (const m of cleaned.matchAll(new RegExp(String.raw`(\`)?((?:[\w.-]+\/)+)?([\w-]+)\.${ext}\b`, 'gi'))) {
    if (m[1] || m[2] || m[3].includes('_') || SOURCE_STEMS.test(m[3])) return 'strong';
    found = 'weak';
  }
  return found;
}

/** Capitalised words that follow a language name in real tech phrasing ("Go API", "Python CLI", "Rust I wrote"). */
const TECH_WORDS = String.raw`(?:APIs?|CLIs?|SDKs?|REST|HTTPS?|JSON|CSV|XML|YAML|TOML|SQL|UI|GUI|TUI|CRUD|MVP|I|Flask|Django|FastAPI|NumPy|Pandas|Express|React|Vue|Svelte|Next|Nest|Tokio|Actix|Axum|Rocket|Gin|Echo|Fiber|Lambda|AWS|GCP|Azure|Docker|Kubernetes|Linux|Windows|macOS|WebAssembly|WASM)`;
/**
 * A capitalised language name followed by another capitalised, non-technical word is a NAME ("with Go Fund Me",
 * "Rust Service Center", "Nodejs Plumbing LLC"): that token may only count as a WEAK mention.
 */
const BRAND_LANGUAGE = new RegExp(String.raw`(?<![\w-])(?:Go|Golang|Rust|Python|Node(?:\.?js|JS)?|Nodejs|TypeScript|JavaScript)(?=\s+(?!${TECH_WORDS}(?![\w'’&.-]))[A-Z][\w'’&.-]*)`, 'g');

/** The request with brand-phrase language names masked out (what STRONG patterns are matched against). */
function maskBrandNames(text: string): string {
  return text.replace(BRAND_LANGUAGE, (token) => '▯'.repeat(token.length));
}

const MENTIONS: MentionRule[] = [
  {
    stack: 'python', label: 'Python',
    strong: [
      /\bpython\s?3\b/i, /\b(?:django|fastapi|numpy)\b/i,
      /\b(?:in|using|with|written in|implemented in|coded in)\s+python\b/i,
      // Not "class": "our python class at the reptile zoo" is a lesson, not a Python class.
      /\bpython\s+(?:function|script|module|package|library|program|cli|tool|service|api|code|backend|server|app(?:lication)?|project)s?\b/i,
    ],
    weak: [/\bpython\b/i, /\b(?:flask|pandas|pip)\b/i],
    fileExtension: 'py',
  },
  {
    stack: 'go', label: 'Go',
    strong: [
      /\bgolang\b/i,
      new RegExp(String.raw`\b(?:written|implemented|coded|built)\s+in\s+${GO_WORD}`, 'i'),
      new RegExp(String.raw`\b(?:in|using|with)\s+${GO_WORD_CAP}`),
      new RegExp(String.raw`${GO_WORD}\s+(?:language|lang|module|service|binary|program|cli|library|package|function|code|server|backend|api|microservice|routine)s?\b`, 'i'),
      /\w\.go\b/,
    ],
    weak: [
      new RegExp(String.raw`\bin\s+${GO_WORD}`, 'i'),
      new RegExp(String.raw`${GO_WORD_CAP}\s+app\b`),
      // A capitalised "Go" mid-sentence that is not the verb ("Go ahead", "Go build it").
      new RegExp(String.raw`(?<=[A-Za-z0-9,;:(/]\s*)${GO_WORD_CAP}(?!\s+(?:to|ahead|back|and|get|make|build|find|live|see|home|through|out|over|up|down|on|for|with|fetch|write|run|check)\b)`),
    ],
  },
  {
    stack: 'rust', label: 'Rust',
    strong: [
      /\brustc\b/i, /\brust\s+crate\b/i,
      /\b(?:in|using|with|written in|implemented in|coded in)\s+rust\b/i,
      /\brust\s+(?:function|library|program|cli|tool|service|binary|code|module|app(?:lication)?|project|backend|server|api)s?\b/i,
      /\bcargo\.toml\b/i, /\bcargo\s+(?:test|build|workspace)\b/i,
    ],
    weak: [/\brust\b/i],
    fileExtension: 'rs',
  },
  {
    stack: 'node-ts', label: 'TypeScript',
    strong: [/\btypescript\b/i, /\w\.tsx?\b/i, /\btsx\b/i],
    weak: [/\bts\b(?!-)/i],
  },
  {
    stack: 'node-js', label: 'JavaScript/Node',
    strong: [/\bnode\.?js\b/i, /\bjavascript\b/i, /\bnpm\b/i, /\w\.m?js\b/i, /\bexpress\.?js\b/i, /\bnode\s+(?:script|cli|module|package|library|program|service|server|backend|api|app)s?\b/i],
    weak: [/\bnode\b/i],
  },
];

/**
 * `masked` has brand-phrase language names blanked out; STRONG patterns only see that. WEAK patterns see the
 * original text, so a brand name still hints at its language (and always needs confirmation).
 */
function mentionStrength(rule: MentionRule, masked: string, original: string, listed: Set<StackId>): Strength | null {
  if (listed.has(rule.stack) || rule.strong.some((pattern) => pattern.test(masked))) return 'strong';
  const file = rule.fileExtension ? sourceFileMention(masked, rule.fileExtension) : null;
  if (file === 'strong') return 'strong';
  return file === 'weak' || rule.weak.some((pattern) => pattern.test(original)) ? 'weak' : null;
}

const STATIC_SHAPE = /\b(?:landing page|static (?:site|page|website)|html page|one[- ]page (?:site|website)|brochure site|portfolio (?:site|page))\b/i;

function listRepoFiles(constraints: StackSelectionInput['constraints']): string[] {
  if (constraints?.repoFiles) return constraints.repoFiles;
  if (constraints?.repoPath && existsSync(constraints.repoPath)) {
    try { return readdirSync(constraints.repoPath); } catch { return []; }
  }
  return [];
}

/** Deterministically pick a TargetStack for a request, with the reasons that decided it. */
export function selectTargetStack(input: StackSelectionInput): StackSelection {
  const request = String(input.request ?? '');
  const constraints = input.constraints ?? {};
  const scores = new Map<StackId, StackCandidate>(STACK_IDS.map((id) => [id, { stack: id, score: 0, reasons: [] }]));
  const add = (id: StackId, score: number, reason: string): void => {
    const c = scores.get(id)!;
    c.score += score;
    c.reasons.push(reason);
  };

  let source: SelectionSource = 'DEFAULT';

  // 1. explicit constraint
  if (constraints.stack && isStackId(constraints.stack)) {
    add(constraints.stack, 1000, `The operator chose the ${TARGET_STACKS[constraints.stack].label} stack.`);
    source = 'EXPLICIT_CONSTRAINT';
  }

  // 2. repo manifests (only the most specific manifest per stack counts once)
  const files = new Set(listRepoFiles(constraints));
  const manifestHits = MANIFESTS.filter((m) => files.has(m.file));
  const seen = new Set<StackId>();
  for (const hit of manifestHits) {
    if (seen.has(hit.stack)) continue;
    seen.add(hit.stack);
    add(hit.stack, 300, `The existing repo is a ${TARGET_STACKS[hit.stack].label} project (${hit.note}).`);
  }
  // tsconfig implies package.json too — a TS repo should not also score as plain JS.
  if (seen.has('node-ts') && seen.has('node-js')) scores.get('node-js')!.score -= 300;
  if (source === 'DEFAULT' && manifestHits.length) source = 'REPO_MANIFEST';

  // 3. language mentions (strong +200, weak +50 — see MENTIONS)
  const masked = maskBrandNames(request);
  const listed = listedLanguages(masked);
  const mentioned = MENTIONS.map((rule) => ({ rule, strength: mentionStrength(rule, masked, request, listed) })).filter((m): m is { rule: MentionRule; strength: Strength } => m.strength !== null);
  // "TypeScript" + "node" → TS wins (a TS project runs on node).
  const hasTs = mentioned.some((m) => m.rule.stack === 'node-ts');
  const effectiveMentions = hasTs ? mentioned.filter((m) => m.rule.stack !== 'node-js') : mentioned;
  const strength = new Map<StackId, Strength>(effectiveMentions.map((m) => [m.rule.stack, m.strength]));
  for (const m of effectiveMentions) {
    if (m.strength === 'strong') add(m.rule.stack, 200, `The request names ${m.rule.label}.`);
    else add(m.rule.stack, 50, `The request may name ${m.rule.label} ("${m.rule.label}" is also an everyday word or a brand here), so this is only a hint.`);
  }
  // Ambiguity is only about languages the request clearly names.
  const effective = effectiveMentions.filter((m) => m.strength === 'strong').map((m) => m.rule.stack);

  // 4. shape
  const shapeHit = STATIC_SHAPE.test(request);
  if (shapeHit) add('static-site', 100, 'The request describes a static page/site with no backend.');

  // 5. default
  add('node-js', 1, 'Light default: Node.js runs on the same runtime Solomon already ships.');

  // 8GB constraint
  if (constraints.lowMemory) {
    for (const id of STACK_IDS) {
      const cls = TARGET_STACKS[id].sandbox.memoryClass;
      if (cls === 'heavy') {
        const chosenByOperator = constraints.stack === id;
        if (chosenByOperator) add(id, 0, 'Heavy compiler on an 8GB box: builds run with one job at a time (CARGO_BUILD_JOBS=1).');
        else add(id, -150, 'Demoted on an 8GB box: its compiler is memory-heavy.');
      } else if (cls === 'moderate') {
        add(id, 0, 'Fits an 8GB box when builds run one package at a time (-p 1).');
      }
    }
  }

  // toolchain presence: reported, never used to silently switch language
  for (const id of STACK_IDS) {
    const probe = input.toolchains?.[id];
    if (probe && !probe.present) scores.get(id)!.reasons.push('Its toolchain is NOT installed on this machine, so a build on it would be BLOCKED.');
  }

  const candidates = Array.from(scores.values())
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || STACK_IDS.indexOf(a.stack) - STACK_IDS.indexOf(b.stack));
  const winner = candidates[0] ?? { stack: 'node-js' as StackId, score: 1, reasons: ['Light default.'] };
  // The source is what actually decided the WINNER (a weak mention that lost to the shape is not the source).
  if (source === 'DEFAULT') {
    if (strength.has(winner.stack)) source = 'LANGUAGE_MENTION';
    else if (shapeHit && winner.stack === 'static-site') source = 'SHAPE';
  }
  const ambiguous = source === 'LANGUAGE_MENTION' && effective.length > 1;
  const weakOnly = source === 'LANGUAGE_MENTION' && strength.get(winner.stack) === 'weak';
  // A language won, but the request ALSO describes a static page: two signals disagree.
  const shapeConflict = source === 'LANGUAGE_MENTION' && shapeHit && winner.stack !== 'static-site';
  const extra: string[] = [];
  if (ambiguous) extra.push(`The request names more than one language (${effective.map((s) => TARGET_STACKS[s].label).join(', ')}); confirm which one to build in.`);
  if (weakOnly) extra.push(`The only sign of ${TARGET_STACKS[winner.stack].label} is a word that also has an everyday meaning; confirm the stack before anything is built.`);
  if (shapeConflict) extra.push('The request also describes a static page/site; confirm whether it should be a static site or a program in the named language.');
  const probe = input.toolchains?.[winner.stack];
  return {
    stack: winner.stack,
    source,
    reasons: [...winner.reasons, ...extra],
    requiresConfirmation: source === 'DEFAULT' || source === 'SHAPE' || ambiguous || weakOnly || shapeConflict,
    ambiguous,
    candidates,
    toolchainPresent: probe ? probe.present : null,
  };
}
