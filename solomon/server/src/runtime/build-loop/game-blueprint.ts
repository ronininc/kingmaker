// ── GAME BLUEPRINT ──────────────────────────────────────────────────────────────────────────────
//
// What the build loop needs to build a game from a conversation:
//   1. INTERVIEW — the questions Solomon asks until the scope is complete (each has a default, so
//      "you decide" / "just build it" always works).
//   2. CHUNKS — the sections invented one at a time. Each chunk has a JSON schema (the local model is
//      held to it via Ollama structured output), a validator that checks it against the chunks
//      BEFORE it (characters live in real districts, missions name real characters/places), and a
//      one-line summary that becomes the next chunk's context (the memory-palace "layup").
// The engine code is the proven Godot template (godot-template.ts); chunks only write data.

export interface InterviewSlot {
  id: string;
  question: string;
  /** Used for "you decide" / "just build it". `seed` is the operator's own words ("a mafia game"). */
  fallback: (seed: string) => string;
}

export const GAME_INTERVIEW: InterviewSlot[] = [
  {
    id: 'premise',
    question: 'What is the premise? Where and when is it set, and who is the player?',
    fallback: (seed) => `A ${seed || 'crime'} story in a fictional city; the player is a newcomer rising through the ranks.`,
  },
  {
    id: 'loop',
    question: 'What does the player do minute to minute: take jobs, deliver, collect, sneak, build an empire?',
    fallback: () => 'Take jobs from characters, travel across the districts, and earn money and respect.',
  },
  {
    id: 'tone',
    question: 'What is the tone: gritty, noir, comedic, over the top?',
    fallback: () => 'Gritty noir with dry humor.',
  },
  {
    id: 'scope',
    question: 'How big should the first playable be: small, medium, or large?',
    fallback: () => 'medium',
  },
  {
    id: 'must',
    question: 'Anything it must include or must avoid?',
    fallback: () => 'Nothing specific.',
  },
];

export type Spec = Record<string, string>;

export function scopeCounts(scope: string): { districts: number; characters: number; missions: number } {
  const s = String(scope || '').toLowerCase();
  if (/\b(?:small|tiny|short|quick|minimal)\b/.test(s)) return { districts: 4, characters: 6, missions: 4 };
  if (/\b(?:large|big|huge|long|full|epic)\b/.test(s)) return { districts: 9, characters: 12, missions: 8 };
  return { districts: 6, characters: 8, missions: 5 };
}

export interface ChunkContext {
  spec: Spec;
  seed: string;
  /** Validated output of the chunks before this one, by chunk id. */
  prior: Record<string, unknown>;
  /** One-line summaries of prior chunks (from the memory palace when available). */
  summaries: string[];
}

export interface ChunkDef {
  id: string;
  title: string;
  /** res://data/<file> inside the Godot project. */
  file: string;
  schema: Record<string, unknown>;
  prompt: (ctx: ChunkContext) => string;
  /** Returns problems; empty = valid. May normalize `value` in place. */
  validate: (value: unknown, ctx: ChunkContext) => string[];
  summarize: (value: unknown) => string;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const HEX = /^#[0-9a-fA-F]{6}$/;
const brief = (spec: Spec) =>
  `Keep the operator's premise exactly: the same setting, era, and the same player role (never swap who the player is).\nPremise: ${spec.premise}\nWhat the player does: ${spec.loop}\nTone: ${spec.tone}\nMust include/avoid: ${spec.must}`;
const layup = (ctx: ChunkContext) => (ctx.summaries.length ? `\nAlready built (stay consistent with it):\n- ${ctx.summaries.join('\n- ')}` : '');

export const GAME_CHUNKS: ChunkDef[] = [
  {
    id: 'concept',
    title: 'Concept',
    file: 'game.json',
    schema: {
      type: 'object',
      properties: { title: { type: 'string' }, intro: { type: 'string' }, logline: { type: 'string' } },
      required: ['title', 'intro', 'logline'],
    },
    prompt: (ctx) => `You are designing a small top-down 2D game.\n${brief(ctx.spec)}\n\nReturn JSON with: "title" (2-4 words, original, no real brands), "logline" (one sentence), "intro" (one or two sentences shown when the game starts, addressed to the player, ending with: Walk with the arrow keys. Press Enter near someone to talk.).`,
    validate: (v) => {
      const o = v as Record<string, unknown>;
      const p: string[] = [];
      if (!str(o?.title) || str(o.title).split(/\s+/).length > 6) p.push('"title" must be 1-6 words');
      if (str(o?.intro).length < 20) p.push('"intro" must be at least a full sentence');
      if (!str(o?.logline)) p.push('"logline" is required');
      return p;
    },
    summarize: (v) => { const o = v as Record<string, string>; return `Concept: "${o.title}" — ${o.logline}`; },
  },
  {
    id: 'world',
    title: 'Districts',
    file: 'world.json',
    schema: {
      type: 'object',
      properties: {
        districts: {
          type: 'array',
          items: { type: 'object', properties: { name: { type: 'string' }, color: { type: 'string' }, description: { type: 'string' } }, required: ['name', 'color', 'description'] },
        },
      },
      required: ['districts'],
    },
    prompt: (ctx) => {
      const n = scopeCounts(ctx.spec.scope).districts;
      return `You are designing the city map of a top-down 2D game.\n${brief(ctx.spec)}${layup(ctx)}\n\nReturn JSON {"districts": [...]} with exactly ${n} districts. Each: "name" (2-3 words, unique), "color" (a dark hex color like #2a3a4a so white text stays readable), "description" (one sentence).`;
    },
    validate: (v, ctx) => {
      const list = (v as { districts?: unknown[] })?.districts;
      const n = scopeCounts(ctx.spec.scope).districts;
      if (!Array.isArray(list)) return ['"districts" must be an array'];
      const p: string[] = [];
      if (list.length < Math.max(3, n - 1)) p.push(`need ${n} districts, got ${list.length}`);
      const names = new Set<string>();
      list.forEach((d, i) => {
        const o = d as Record<string, unknown>;
        if (!str(o.name)) p.push(`district ${i + 1} has no name`);
        if (names.has(str(o.name).toLowerCase())) p.push(`duplicate district "${str(o.name)}"`);
        names.add(str(o.name).toLowerCase());
        if (!HEX.test(str(o.color))) o.color = '#2a3140'; // normalize, not fatal
      });
      if (list.length > 9) (v as { districts: unknown[] }).districts = list.slice(0, 9);
      return p;
    },
    summarize: (v) => `Districts: ${((v as { districts: Array<{ name: string }> }).districts).map((d) => d.name).join(', ')}`,
  },
  {
    id: 'characters',
    title: 'Characters',
    file: 'characters.json',
    schema: {
      type: 'object',
      properties: {
        characters: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, role: { type: 'string' }, district: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } } },
            required: ['name', 'role', 'district', 'lines'],
          },
        },
      },
      required: ['characters'],
    },
    prompt: (ctx) => {
      const n = scopeCounts(ctx.spec.scope).characters;
      const districts = ((ctx.prior.world as { districts: Array<{ name: string }> }).districts).map((d) => d.name);
      return `You are writing the cast of a top-down 2D game.\n${brief(ctx.spec)}${layup(ctx)}\n\nReturn JSON {"characters": [...]} with exactly ${n} characters. Each: "name" (unique, original), "role" (a few words), "district" (EXACTLY one of: ${districts.map((d) => `"${d}"`).join(', ')}), "lines" (2-3 short things they say, in the tone).`;
    },
    validate: (v, ctx) => {
      const list = (v as { characters?: unknown[] })?.characters;
      if (!Array.isArray(list)) return ['"characters" must be an array'];
      const districts = new Map(((ctx.prior.world as { districts: Array<{ name: string }> }).districts).map((d) => [d.name.toLowerCase(), d.name]));
      const p: string[] = [];
      if (list.length < 3) p.push(`need at least 3 characters, got ${list.length}`);
      const names = new Set<string>();
      list.forEach((c, i) => {
        const o = c as Record<string, unknown>;
        if (!str(o.name)) p.push(`character ${i + 1} has no name`);
        if (names.has(str(o.name).toLowerCase())) p.push(`duplicate character "${str(o.name)}"`);
        names.add(str(o.name).toLowerCase());
        const home = districts.get(str(o.district).toLowerCase());
        if (!home) p.push(`"${str(o.name)}" lives in "${str(o.district)}", which is not a district`);
        else o.district = home; // exact casing for the engine lookup
        if (!Array.isArray(o.lines) || !(o.lines as unknown[]).some((l) => str(l))) p.push(`"${str(o.name)}" needs at least one line`);
      });
      return p;
    },
    summarize: (v) => `Characters: ${((v as { characters: Array<{ name: string; role: string; district: string }> }).characters).map((c) => `${c.name} (${c.role}, ${c.district})`).join('; ')}`,
  },
  {
    id: 'missions',
    title: 'Missions',
    file: 'missions.json',
    schema: {
      type: 'object',
      properties: {
        missions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' }, giver: { type: 'string' }, briefing: { type: 'string' }, objective: { type: 'string' },
              target: { type: 'string' }, reward_money: { type: 'integer' }, reward_respect: { type: 'integer' }, success: { type: 'string' },
            },
            required: ['title', 'giver', 'briefing', 'objective', 'target', 'reward_money', 'reward_respect', 'success'],
          },
        },
      },
      required: ['missions'],
    },
    prompt: (ctx) => {
      const n = scopeCounts(ctx.spec.scope).missions;
      const chars = ((ctx.prior.characters as { characters: Array<{ name: string }> }).characters).map((c) => c.name);
      const districts = ((ctx.prior.world as { districts: Array<{ name: string }> }).districts).map((d) => d.name);
      return `You are writing the mission chain of a top-down 2D game.\n${brief(ctx.spec)}${layup(ctx)}\n\nReturn JSON {"missions": [...]} with exactly ${n} missions that tell one escalating story. Each: "title", "giver" (EXACTLY one of the characters: ${chars.map((c) => `"${c}"`).join(', ')}), "briefing" (what the giver says), "objective" (short instruction shown on screen), "target" (EXACTLY one character name or one district: ${districts.map((d) => `"${d}"`).join(', ')}; never the giver), "reward_money" (integer), "reward_respect" (integer), "success" (one line when it is done).`;
    },
    validate: (v, ctx) => {
      const list = (v as { missions?: unknown[] })?.missions;
      if (!Array.isArray(list)) return ['"missions" must be an array'];
      const chars = new Map(((ctx.prior.characters as { characters: Array<{ name: string }> }).characters).map((c) => [c.name.toLowerCase(), c.name]));
      const districts = new Map(((ctx.prior.world as { districts: Array<{ name: string }> }).districts).map((d) => [d.name.toLowerCase(), d.name]));
      const p: string[] = [];
      if (list.length < 2) p.push(`need at least 2 missions, got ${list.length}`);
      list.forEach((m, i) => {
        const o = m as Record<string, unknown>;
        const giver = chars.get(str(o.giver).toLowerCase());
        if (!giver) p.push(`mission ${i + 1} giver "${str(o.giver)}" is not a character`);
        else o.giver = giver;
        const target = chars.get(str(o.target).toLowerCase()) ?? districts.get(str(o.target).toLowerCase());
        if (!target) p.push(`mission ${i + 1} target "${str(o.target)}" is not a character or district`);
        else o.target = target;
        if (giver && target && giver === target) p.push(`mission ${i + 1} sends the player to its own giver`);
        o.reward_money = Math.max(0, Math.round(Number(o.reward_money) || 0));
        o.reward_respect = Math.max(0, Math.round(Number(o.reward_respect) || 0));
        if (!str(o.title) || !str(o.briefing) || !str(o.objective)) p.push(`mission ${i + 1} needs a title, briefing and objective`);
      });
      return p;
    },
    summarize: (v) => `Missions: ${((v as { missions: Array<{ title: string; giver: string; target: string }> }).missions).map((m) => `${m.title} (${m.giver} → ${m.target})`).join('; ')}`,
  },
];
