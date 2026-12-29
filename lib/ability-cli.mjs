// lib/ability-cli.mjs — the ability forge from a terminal (docs/ABILITY-FORGE.md):
//   kingmaker ability forge "<requirement>" [--draft <file|->] [--rights <file>] [--model NAME] [--json]
//     requirement → draft (file, or the local model) → screens → Oracle → GATED proposal in the outbox.
//     It never approves, accepts or graduates an ability. Exit 0 only for `gated`.
//   kingmaker ability mint-skill <method-id> [--json]   mint a release-reviewed catalog skill only
//   kingmaker ability gap [--json]                      show why a drafted ability cannot be minted locally
import { readFileSync } from 'node:fs';
import { resolvePaths } from './paths.mjs';
import { forgeAbility, localSkillMintGap, mintReviewedCatalogSkill } from './ability-forge.mjs';
import { localModelTurn } from './local-turn.mjs';
import { detectDevice, firstRunModelPlan } from './mac-profiles.mjs';

export const ABILITY_USAGE = [
  'usage: kingmaker ability forge "<requirement>" [--draft <file|->] [--rights <file>] [--model NAME] [--json]',
  '       kingmaker ability mint-skill <method-id> [--json]',
  '       kingmaker ability gap [--json]',
].join('\n');

const VALUE_FLAGS = new Set(['--draft', '--rights', '--model']);
const MAX_STDIN = 200_000;

function parseAbilityArgs(args) {
  const words = [], opts = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') { words.push(...args.slice(i + 1)); break; }
    if (!a.startsWith('--')) { words.push(a); continue; }
    if (a === '--json') { opts.json = true; continue; }
    if (!VALUE_FLAGS.has(a)) throw new Error(`unknown option ${a}`);
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error(`${a} needs a value`);
    opts[a.slice(2)] = args[i += 1];
  }
  return { words, opts };
}

async function readInput(input) {
  let text = '';
  for await (const chunk of input) { text += chunk; if (text.length > MAX_STDIN) throw new Error(`the text on stdin is over ${MAX_STDIN} characters`); }
  return text;
}

const baseUrl = (base) => base.replace(/\/$/, '');

/** Run one ability command. `reasoner` and `complete` can be injected for tests; otherwise the local model is used. */
export async function cmdAbility(args, {
  state = resolvePaths().state, output = process.stdout, errors = process.stderr, input = process.stdin,
  reasoner = undefined, complete = undefined, fetchImpl = fetch, base = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
} = {}) {
  const out = (s) => output.write(`${s}\n`), note = (s) => errors.write(`${s}\n`);
  const [verb = '', ...rest] = args;
  if (!['forge', 'mint-skill', 'gap'].includes(verb)) { note(ABILITY_USAGE); return 2; }
  let parsed;
  try { parsed = parseAbilityArgs(rest); } catch (error) { note(`✗ ${error.message}`); note(ABILITY_USAGE); return 2; }
  const { words, opts } = parsed;
  try {
    if (verb === 'gap') {
      const gap = localSkillMintGap();
      if (opts.json) out(JSON.stringify(gap, null, 2));
      else out(`Local skill mint: ${gap.status} (${gap.reason})\n${gap.detail}`);
      return 0;
    }
    if (verb === 'mint-skill') {
      const id = words[0];
      if (!id || words.length > 1) { note(ABILITY_USAGE); return 2; }
      const r = mintReviewedCatalogSkill(state, id);
      if (opts.json) out(JSON.stringify(r, null, 2));
      else out(r.ok ? `Minted reviewed skill ${id} at ${r.dir}` : `Refused: ${r.error ?? 'not a release-reviewed catalog method'}${r.flags?.length ? ` (${r.flags.join(', ')})` : ''}`);
      return r.ok ? 0 : 1;
    }
    // forge
    const requirement = words.join(' ').trim();
    if (!requirement) { note(ABILITY_USAGE); return 2; }
    if (!opts.rights) { note('✗ --rights <file> is needed: a JSON file with { "source": "own-work", "attested": true, "testInput": { ... } }. Only the owner asserts rights.'); note(ABILITY_USAGE); return 2; }
    let rights;
    try { rights = JSON.parse(readFileSync(opts.rights, 'utf8')); } catch (error) { note(`✗ the rights file cannot be read as JSON: ${error.message}`); return 1; }
    if (!rights || typeof rights !== 'object' || Array.isArray(rights)) { note('✗ the rights file must hold one JSON object.'); return 1; }
    let draftText = null;
    if (opts.draft !== undefined) {
      try { draftText = opts.draft === '-' ? await readInput(input) : readFileSync(opts.draft, 'utf8'); }
      catch (error) { note(`✗ the draft cannot be read: ${error.message}`); return 1; }
    }
    // The local model is asked only when a reasoner or a draft is needed and none was injected.
    let model = opts.model ?? null;
    if (reasoner === undefined || (draftText === null && complete === undefined)) {
      if (!model) {
        let installed = [];
        try { installed = ((await (await fetchImpl(`${baseUrl(base)}/api/tags`)).json()).models ?? []).map((m) => m.name); } catch { /* no local server */ }
        model = firstRunModelPlan(detectDevice(), { installed }).use?.tag ?? null;
      }
      if (model) {
        if (reasoner === undefined) reasoner = ({ preamble = '', prompt }) => localModelTurn(model, prompt, { brief: preamble, temperature: 0, base, fetchImpl });
        if (complete === undefined) complete = (system, user) => localModelTurn(model, `${system}\n\n${user}`, { temperature: 0, base, fetchImpl });
      } else if (reasoner === undefined) reasoner = null;
    }
    const result = await forgeAbility({ state, requirement, ...(draftText !== null ? { draft: draftText } : {}), ...(complete ? { complete } : {}), rights, reasoner });
    if (opts.json) out(JSON.stringify(result, null, 2));
    else {
      out(`Forge result: ${result.status}${result.stage ? ` (${result.stage})` : ''}${result.methodId ? ` — ${result.methodId} ${result.version}` : ''}`);
      if (result.reasons?.length) out(`Reasons: ${result.reasons.join(', ')}`);
      if (result.detail) out(`Detail: ${result.detail}`);
      if (result.next) out(result.next);
      if (result.status === 'gated') out('Nothing was approved, accepted or minted. The proposal waits in the outbox for the owner key.');
    }
    return result.status === 'gated' ? 0 : 1;
  } catch (error) { note(`✗ ${error.message}`); return 1; }
}
