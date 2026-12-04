// THE OPERATOR'S SKILL LIBRARY → SOLOMON'S ENGINES.
//
// Operator, 2026-10-05: "give Solomon access to my skills for Blender — and all of my other engines too, I have skills
// for each." Solomon's engines each own a knowledge shard (sovereign-knowledge-base.ts: conductor, evidence, codegen,
// titan, fabrication, blender, godot, openaleph, sandbox, digital-twin) and every turn retrieves from the shards it
// needs — but no skill ever went in, so he planned Blender work without the 190+ Blender skills on this machine.
//
//   DISCOVER  every SKILL.md under the skill roots (~/.claude/skills, ~/.claude/vendor-skills, ~/.claude/solomon/vendor —
//             SOLOMON_SKILL_ROOTS overrides), plus each skill's references/*.md. Parked skills are not a root.
//   ASSIGN    each skill to the engine(s) it serves: the operator's pins first (~/.claude/solomon/skill-engines.json,
//             {"<skill>": ["blender", "titan"]}), then whole vendored packs (blender-skills → blender, the game
//             studio → godot), then phrase rules over the skill's name and description; anything else is codegen.
//             The automatic map is written beside the index (skill-engines.auto.json) so it can be read and pinned.
//   INDEX     into those shards, every chunk labelled with its skill, re-indexing only what changed (the shard keys a
//             source by its content hash, so an edited skill's old chunks are deleted, never left to go stale).
//   SERVE     skillsForEngine(engine, task): the few skills that fit a task, with their full instructions, for the
//             engine to follow — and the per-turn engine retrieval already reads the same shards.
// Local only: the files never leave the machine to be indexed; a file holding an unmistakable key shape is held back.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  KNOWLEDGE_ENGINE_IDS, deleteEngineKnowledgeSource, ingestKnowledgeSource, searchKnowledge,
  type KnowledgeEmbeddingProvider, type KnowledgeEngineId,
} from './sovereign-knowledge-base.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';

export interface SkillRoot { path: string; kind: 'own' | 'vendor' }
export interface DiscoveredSkill {
  id: string;
  name: string;
  description: string;
  kind: 'own' | 'vendor';
  pack: string;
  path: string;
  references: string[];
}
interface SkillState { name: string; description: string; path: string; files: string[]; engines: KnowledgeEngineId[]; sha: string; sources: Partial<Record<KnowledgeEngineId, string[]>> }
interface LibraryState { version: 1; syncedAt: string | null; skills: Record<string, SkillState> }
export interface SkillSyncResult { skills: number; indexed: number; unchanged: number; removed: number; failed: Array<{ id: string; error: string }>; held: string[]; byEngine: Record<string, number> }
export interface EngineSkill { id: string; name: string; description: string; path: string; instructions: string }

const MAX_FILE_BYTES = 200_000;
// Unmistakable key SHAPES only. The broader egress guard's "labelled secret" rule (secret: …, api_key = …) fires on
// every code example that reads a key from env, and held back eight real skills (google-oauth-connector, totp-mfa,
// turnstile-spin …). Indexing never leaves this machine; anything retrieved that later goes to a cloud model passes
// the reasoning router's own egress guard there. Keys start at a word boundary ("risk-classified…" is not "sk-…").
const KEY_SHAPE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|\b[sr]k_live_[A-Za-z0-9]{16,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{35}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/;
// One file's embedding may not hold the library hostage: an embedder that stops answering (a busy local model, no
// HTTP timeout) fails THAT skill — retried next pass — and the sync moves on instead of blocking every later sync.
const FILE_TIMEOUT_MS = 120_000;
function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Not unref'd: the sync is awaiting this timer, so it must keep the process alive until it fires or is cleared.
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`SKILL_INDEX_TIMEOUT: ${what} took over ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
const MAX_REFS = 20;
const ENGINES = KNOWLEDGE_ENGINE_IDS as readonly string[];
const isEngine = (v: unknown): v is KnowledgeEngineId => ENGINES.includes(String(v));

export function defaultSkillRoots(env: NodeJS.ProcessEnv = process.env): SkillRoot[] {
  const custom = String(env.SOLOMON_SKILL_ROOTS ?? '').trim();
  if (custom) return custom.split(':').filter(Boolean).map((p) => ({ path: resolve(p), kind: /solomon\/vendor/.test(p) ? 'vendor' as const : 'own' as const }));
  const h = join(homedir(), '.claude');
  // crm-bots: methods the owner saved to Solomon from any of his CRMs (crm-bot-runner.ts), one folder per CRM.
  const crmBots = String(env.SOLOMON_CRM_BOT_SKILLS ?? '').trim() || join(h, 'solomon', 'crm-bots');
  return [{ path: join(h, 'skills'), kind: 'own' }, { path: join(h, 'vendor-skills'), kind: 'own' }, { path: join(h, 'solomon', 'vendor'), kind: 'vendor' }, { path: resolve(crmBots), kind: 'own' }];
}
export function skillEnginesFile(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.SOLOMON_SKILL_ENGINES_FILE ?? '').trim() || join(homedir(), '.claude', 'solomon', 'skill-engines.json');
}
function libraryDir(): string { return join(getDataRoot(), 'skill-library'); }

// ── DISCOVER ──────────────────────────────────────────────────────────────────────────────────────────────────
/** name + description from YAML frontmatter, including a folded/literal block (`description: >-` + indented lines). */
function frontmatter(text: string): { name: string; description: string } {
  const lines = (/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '').split(/\r?\n/);
  const field = (key: string): string => {
    const i = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
    if (i < 0) return '';
    const parts = [lines[i]!.slice(key.length + 1).trim().replace(/^[>|][-+]?$/, '')];
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]!); j += 1) parts.push(lines[j]!.trim());
    return parts.join(' ').replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  };
  return { name: field('name'), description: field('description') };
}
const stripFrontmatter = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();

export function discoverSkills(roots: SkillRoot[] = defaultSkillRoots()): DiscoveredSkill[] {
  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  const ids = new Set<string>();
  const walk = (root: SkillRoot, dir: string, depth: number) => {
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === 'SKILL.md')) {
      let real: string;
      try { real = realpathSync(join(dir, 'SKILL.md')); } catch { return; }
      if (!seen.has(real)) {
        seen.add(real);
        let text = '';
        try { text = readFileSync(real, 'utf8'); } catch { /* unreadable: skipped */ }
        const fm = frontmatter(text);
        const name = fm.name || basename(dir);
        const pack = relative(root.path, dir).split(/[\\/]/)[0] || name;
        let id = root.kind === 'vendor' ? `${pack}/${name}` : name;
        if (ids.has(id)) id = `${pack}/${name}`;
        if (ids.has(id)) id = `${id}#${createHash('sha1').update(real).digest('hex').slice(0, 6)}`;
        ids.add(id);
        const refs: string[] = [];
        for (const sub of ['references', 'refs']) {
          try { for (const f of readdirSync(join(dirname(real), sub)).sort()) if (/\.(?:md|markdown)$/i.test(f) && refs.length < MAX_REFS) refs.push(join(dirname(real), sub, f)); } catch { /* none */ }
        }
        out.push({ id, name, description: fm.description, kind: root.kind, pack, path: real, references: refs });
      }
    }
    if (depth <= 0) return;
    for (const e of entries) {
      // Vendored packs keep their skills under .claude/skills, so only VCS/cache dot-folders are skipped.
      if (['.git', '.github', '.cache', '.venv', 'node_modules', 'references', 'refs'].includes(e.name)) continue;
      const p = join(dir, e.name);
      let isDir = e.isDirectory();
      if (e.isSymbolicLink()) { try { isDir = statSync(p).isDirectory(); } catch { isDir = false; } }
      if (isDir) walk(root, p, depth - 1);
    }
  };
  for (const root of roots) if (existsSync(root.path)) walk(root, root.path, 6);
  return out;
}

// ── ASSIGN ────────────────────────────────────────────────────────────────────────────────────────────────────
// Whole vendored packs that serve one engine.
const PACK_ENGINE: Record<string, KnowledgeEngineId> = {
  'blender-skills': 'blender', 'claude-blender': 'blender', 'Blender-Superskill': 'blender',
  'claude-code-game-studios': 'godot', 'ai-website-cloner-template': 'codegen',
};
// Bundles that sit among the operator's own skills (~/.claude/skills/<bundle>/skills/*): every skill in the bundle serves
// this engine first, plus at most one engine its own phrases pick (research → evidence, video → titan).
const BUNDLE_ENGINE: Record<string, KnowledgeEngineId> = {
  'universal-modder': 'godot', // game modding is game development (.claude/skills/universal-modder, vendored 2026-10-07)
};
// Phrase rules, checked on the skill's NAME first, then its description. Whole phrases only: "game theory" is not a
// game engine, "skill" is not orchestration. A skill may serve two engines; nothing matched → codegen.
const RULES: Array<[KnowledgeEngineId, RegExp]> = [
  ['blender', /\bblender\b|\bbpy\b|\.blend\b/],
  ['godot', /\bgodot\b|gdscript|game[- ]dev|game engine|playable|level design|\bgame (?:asset|art|design|studio|scene)/],
  // Not bare "fabricat": these skills say "never fabricate a fact" far more often than they make parts.
  ['fabrication', /openscad|\bcad\b|\bstl\b|3d[- ]print|\bcnc\b|digital fabrication|fabrication (?:lane|engine|toolchain)|toolpath|build123d|cadquery|laser[- ]cut|parametric (?:3d|cad|part|model)/],
  ['titan', /\bvideos?\b|\breels?\b|\brender(?:s|ing|ed)?\b|animation|webgl|webgpu|three\.?js|turntable|\bsvg\b|thumbnail|cinematic|\bgltf\b|\bglb\b|image generation|visual effects?|motion graphics?|ad creative/],
  ['openaleph', /osint|investigat|geolocat|relationship graph|identity resol|littlesis|dossier|background check|due diligence|link analysis/],
  ['sandbox', /sandbox|untrusted|malware|\bssrf\b|abuse|tenancy wall|encrypt|\btotp\b|\bmfa\b|\brbac\b|vulnerab|exploit|egress|security review|hardening/],
  ['digital-twin', /forecast|digital twin|simulat|scenario model|demand model|estimator|what-if|paper[- ]trad/],
  ['evidence', /research|\brecon\b|look ?up|web search|evidence|scrap|crawl|open data|\bcomps\b|lead mining|prospect|enrich|fact[- ]check|citation/],
  ['conductor', /orchestrat|governance|autonomy tiers?|daemon|daily shift|approval gate|switchboard|fleet/],
];

export function readSkillPins(file: string = skillEnginesFile()): Record<string, KnowledgeEngineId[]> {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const map = (raw.skills && typeof raw.skills === 'object' ? raw.skills : raw) as Record<string, unknown>;
    const out: Record<string, KnowledgeEngineId[]> = {};
    for (const [k, v] of Object.entries(map)) {
      const list = (Array.isArray(v) ? v : [v]).filter(isEngine);
      if (list.length) out[k] = [...new Set(list)];
    }
    return out;
  } catch { return {}; }
}

/** The engines a skill serves: a pin (by id or name) wins, then its pack (or bundle), then the phrase rules, else codegen. */
export function assignSkillEngines(skill: Pick<DiscoveredSkill, 'id' | 'name' | 'description' | 'kind' | 'pack'>, pins: Record<string, KnowledgeEngineId[]> = {}): KnowledgeEngineId[] {
  const pinned = pins[skill.id] ?? pins[skill.name];
  if (pinned?.length) return pinned;
  if (skill.kind === 'vendor' && PACK_ENGINE[skill.pack]) return [PACK_ENGINE[skill.pack]!];
  const name = skill.name.toLowerCase().replace(/[-_]+/g, ' ');
  const desc = skill.description.toLowerCase();
  const hits: KnowledgeEngineId[] = RULES.filter(([, re]) => re.test(name)).map(([e]) => e);
  for (const [e, re] of RULES) if (!hits.includes(e) && re.test(desc)) hits.push(e);
  const bundle = BUNDLE_ENGINE[skill.pack];
  if (bundle) return [bundle, ...hits.filter((e) => e !== bundle)].slice(0, 2);
  return hits.length ? hits.slice(0, 2) : ['codegen'];
}

// ── INDEX ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function loadState(): Promise<LibraryState> {
  try { const s = JSON.parse(await readFile(join(libraryDir(), 'state.json'), 'utf8')) as LibraryState; if (s?.version === 1 && s.skills) return s; } catch { /* first run */ }
  return { version: 1, syncedAt: null, skills: {} };
}
async function saveJson(name: string, value: unknown): Promise<void> {
  await mkdir(libraryDir(), { recursive: true });
  const target = join(libraryDir(), name);
  await writeFile(`${target}.tmp`, JSON.stringify(value, null, 1) + '\n', 'utf8');
  await rename(`${target}.tmp`, target);
}
const fileSha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

let syncing: Promise<SkillSyncResult> | null = null;

/** Index the skill library into the engine shards. Re-indexes only what changed; never throws for one bad skill. */
export function syncSkillLibrary(input: { tenantId?: string; roots?: SkillRoot[]; pinsFile?: string; embeddingProvider?: KnowledgeEmbeddingProvider; fileTimeoutMs?: number } = {}): Promise<SkillSyncResult> {
  if (syncing) return syncing;
  syncing = runSync(input).finally(() => { syncing = null; });
  return syncing;
}

async function runSync(input: { tenantId?: string; roots?: SkillRoot[]; pinsFile?: string; embeddingProvider?: KnowledgeEmbeddingProvider; fileTimeoutMs?: number }): Promise<SkillSyncResult> {
  const tenantId = input.tenantId ?? 'primary';
  const skills = discoverSkills(input.roots ?? defaultSkillRoots());
  const pins = readSkillPins(input.pinsFile ?? skillEnginesFile());
  const state = await loadState();
  const result: SkillSyncResult = { skills: skills.length, indexed: 0, unchanged: 0, removed: 0, failed: [], held: [], byEngine: {} };
  const auto: Record<string, KnowledgeEngineId[]> = {};
  const dropSources = async (entry: SkillState) => {
    for (const [engine, ids] of Object.entries(entry.sources)) for (const id of ids ?? []) await deleteEngineKnowledgeSource(tenantId, engine as KnowledgeEngineId, id).catch(() => undefined);
  };

  for (const skill of skills) {
    const engines = assignSkillEngines(skill, pins);
    auto[skill.id] = engines;
    for (const e of engines) result.byEngine[e] = (result.byEngine[e] ?? 0) + 1;
    // A file that reads like it carries a credential is never indexed (its path is reported, never its content).
    const files = [skill.path, ...skill.references].filter((f) => {
      try {
        if (statSync(f).size > MAX_FILE_BYTES) { result.held.push(f); return false; }
        if (KEY_SHAPE.test(readFileSync(f, 'utf8'))) { result.held.push(f); return false; }
        return true;
      } catch { return false; }
    });
    if (!files.includes(skill.path)) continue;
    const sha = createHash('sha256').update(JSON.stringify([engines, files.map((f) => [f, fileSha(f)])])).digest('hex');
    const prev = state.skills[skill.id];
    if (prev && prev.sha === sha) { result.unchanged += 1; continue; }
    try {
      if (prev) await dropSources(prev);
      delete state.skills[skill.id];
      const sources: Partial<Record<KnowledgeEngineId, string[]>> = {};
      for (const engine of engines) {
        for (const file of files) {
          const label = file === skill.path
            ? `[skill: ${skill.id} — ${skill.description.slice(0, 160)}]`
            : `[skill: ${skill.id} · ${relative(dirname(skill.path), file)}]`;
          const ingested = await withTimeout(ingestKnowledgeSource({ tenantId, filePath: file, engineId: engine, chunkHeader: label, embeddingProvider: input.embeddingProvider }), input.fileTimeoutMs ?? FILE_TIMEOUT_MS, relative(dirname(skill.path), file) || skill.id);
          (sources[engine] ??= []).push(ingested.receipt.sourceId);
        }
      }
      state.skills[skill.id] = { name: skill.name, description: skill.description, path: skill.path, files, engines, sha, sources };
      result.indexed += 1;
    } catch (error) {
      result.failed.push({ id: skill.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // A skill that is gone from disk leaves its shards too.
  const present = new Set(skills.map((s) => s.id));
  for (const [id, entry] of Object.entries(state.skills)) {
    if (present.has(id)) continue;
    await dropSources(entry);
    delete state.skills[id];
    result.removed += 1;
  }
  state.syncedAt = new Date().toISOString();
  await saveJson('state.json', state);
  await saveJson('skill-engines.auto.json', { note: `Solomon's automatic skill → engine map. To change one, pin it in ${skillEnginesFile()} as {"<skill>": ["blender"]}.`, engines: ENGINES, skills: auto });
  return result;
}

/** What the library holds now, per engine (for status surfaces and "which skills does Blender have?"). */
export async function skillLibraryStatus(): Promise<{ syncedAt: string | null; skills: number; byEngine: Record<string, number> }> {
  const state = await loadState();
  const byEngine: Record<string, number> = {};
  for (const s of Object.values(state.skills)) for (const e of s.engines) byEngine[e] = (byEngine[e] ?? 0) + 1;
  return { syncedAt: state.syncedAt, skills: Object.keys(state.skills).length, byEngine };
}

// ── SERVE ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Words that say nothing about WHICH skill fits ("write a function that…", "build me a script…").
const GENERIC = new Set(('the and for with that this from into your you our their them make build create write code script function '
  + 'returns return using use uses used want need should would could please can will just like into onto about also then than when what '
  + 'which who how why where all any each every one two new get set run its his her has have had are was were been being does did not '
  + 'javascript typescript python js ts file files thing things way ways skill skills solomon operator').split(' '));
const words = (s: string) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !GENERIC.has(w)));
const overlap = (a: Set<string>, b: Set<string>) => { let n = 0; for (const w of a) if (b.has(w)) n += 1; return n; };

/** The skills that fit a task for one engine, best first, each with its full instructions (capped). */
/** minOverlap: how many real words (not "write", "function" …) a skill's name + description must share with the task
 *  before it is handed over — a vector search always returns SOMETHING, and an unrelated skill only misleads. */
export async function skillsForEngine(input: { tenantId?: string; engineId: KnowledgeEngineId; task: string; limit?: number; maxChars?: number; minOverlap?: number; embeddingProvider?: KnowledgeEmbeddingProvider }): Promise<EngineSkill[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 2, 5));
  const maxChars = Math.max(500, Math.min(input.maxChars ?? 6000, 20_000));
  const state = await loadState();
  const byFile = new Map<string, string>();
  for (const [id, s] of Object.entries(state.skills)) if (s.engines.includes(input.engineId)) for (const f of s.files) byFile.set(resolve(f), id);
  if (!byFile.size) return [];
  const want = words(input.task);
  const minOverlap = Math.max(0, input.minOverlap ?? 1);
  const fits = (id: string) => { const st = state.skills[id]!; return overlap(want, words(`${st.name.replace(/[-_]/g, ' ')} ${st.description}`)) >= minOverlap; };
  const picked: string[] = [];
  try {
    const rows = await searchKnowledge({ tenantId: input.tenantId ?? 'primary', engineId: input.engineId, query: input.task, limit: limit * 6, embeddingProvider: input.embeddingProvider });
    for (const row of rows) {
      const id = byFile.get(resolve(String((row as { source_path?: string }).source_path ?? '')));
      if (id && !picked.includes(id) && fits(id)) picked.push(id);
      if (picked.length >= limit) break;
    }
  } catch { /* no embedder or empty shard: the word match below still answers */ }
  if (picked.length < limit) {
    const ranked = [...new Set(byFile.values())]
      .filter((id) => !picked.includes(id))
      .map((id) => { const st = state.skills[id]!; return { id, n: overlap(want, words(`${st.name.replace(/[-_]/g, ' ')} ${st.description}`)) }; })
      .filter((r) => r.n > 0 && r.n >= minOverlap).sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
    for (const r of ranked) { if (picked.length >= limit) break; picked.push(r.id); }
  }
  const out: EngineSkill[] = [];
  for (const id of picked) {
    const s = state.skills[id]!;
    let body = '';
    try { body = stripFrontmatter(await readFile(s.path, 'utf8')); } catch { continue; }
    out.push({ id, name: s.name, description: s.description, path: s.path, instructions: body.length > maxChars ? `${body.slice(0, maxChars)}\n…(truncated; full skill at ${s.path})` : body });
  }
  return out;
}

/** The skills as one prompt block an engine can put in front of its planning prompt. Empty when none fit. */
export function formatSkillContext(skills: EngineSkill[]): string {
  if (!skills.length) return '';
  return ['The operator\'s own skills for this kind of work — follow them where they apply:', ...skills.map((s) => `\n### Skill: ${s.name}${s.description ? ` — ${s.description.slice(0, 200)}` : ''}\n${s.instructions}`)].join('\n');
}

/** One block for an engine + task, or '' — the one call an engine's planner makes. Never throws. */
export async function engineSkillContext(engineId: KnowledgeEngineId, task: string, opts: { limit?: number; maxChars?: number; minOverlap?: number } = {}): Promise<string> {
  try { return formatSkillContext(await skillsForEngine({ engineId, task, ...opts })); } catch { return ''; }
}

// ── Keep it current: at startup, then every half hour (cheap when nothing changed — it only hashes the files). ──
let timer: ReturnType<typeof setInterval> | null = null;
export function startSkillLibrarySync(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || env.NODE_ENV === 'test' || String(env.SOLOMON_SKILL_LIBRARY ?? '').trim().toLowerCase() === 'off') return false;
  const pass = () => syncSkillLibrary().then((r) => {
    if (r.indexed || r.removed || r.failed.length) logger.info('skill-library', 'Skill library synced into the engine shards', { skills: r.skills, indexed: r.indexed, unchanged: r.unchanged, removed: r.removed, failed: r.failed.length, held: r.held.length, byEngine: r.byEngine });
  }).catch((error) => logger.warn('skill-library', 'Skill library sync failed', { error: error instanceof Error ? error.message : String(error) }));
  setTimeout(pass, 20_000).unref?.();
  timer = setInterval(pass, 30 * 60_000);
  timer.unref?.();
  return true;
}
