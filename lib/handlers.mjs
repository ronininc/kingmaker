// lib/handlers.mjs — the churn job-class handlers. Open-source tooling only: this
// estate's own Node.js runtime plus templates derived from estate exemplars —
//   SKILL.md format exemplar: /opt/muse/skills/documents/SKILL.md (a `# Title`,
//     `## ` sections, one-idea bullets) with its sibling skill.yaml metadata file
//     (/opt/muse/skills/documents/skill.yaml), and the skill template guidance in
//     /opt/muse/skills/custom-connector-setup/templates/skill/.
//   AGENT.md format exemplar: the 256-programme's clean-room definitions, e.g.
//     ~/workspace/harvest-rajshalem5-2026-10-29/clean-room-builds/tranche-1/rust-expert/AGENT.md
//     (YAML frontmatter name/description/metadata.includeInPrompt, then Purpose /
//     Operating method / Decision rules / Failure handling / Boundaries / Output contract).
// Minting writes ONLY from the job's brief: brief sentences become the body, the
// remaining sections are procedural boilerplate that makes no factual claim about
// the world — a minted file must be able to pass the format-gate's fabricated-claim
// scan on its first run.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/** Resolve a job's output target inside the churn home. Escapes fail the job. */
export function resolveTarget(home, target) {
  const abs = resolve(home, target);
  if (abs !== resolve(home) && !abs.startsWith(resolve(home) + sep)) {
    throw new Error(`output target ${JSON.stringify(target)} escapes the churn home — churn writes only inside its home`);
  }
  return abs;
}

const sentences = (text) => String(text ?? '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const bullets = (items) => items.map((i) => `- ${i}`).join('\n');
const slugOk = (name) => /^[a-z0-9][a-z0-9-]*$/.test(name ?? '');

// ---------------------------------------------------------------- skill-mint
function skillMint(job, { home }) {
  const { name, title, brief, steps = [], checks = [], boundaries = [] } = job.spec ?? {};
  if (!slugOk(name)) throw new Error(`skill-mint needs a slug name, got ${JSON.stringify(name)}`);
  if (!title || !brief) throw new Error('skill-mint needs spec.title and spec.brief');
  const dir = join(resolveTarget(home, job.outputTarget), name);
  mkdirSync(dir, { recursive: true });
  const method = steps.length ? steps : [
    'Work from the brief\'s stated inputs only; where the brief is silent, state the gap instead of inventing a requirement.',
    'Keep one idea per step and do the steps in order, recording what each step produced.',
    'Stop and report when a step cannot be completed from the material at hand.',
  ];
  const md = `# ${title}

## What this skill does

${bullets(sentences(brief))}

## Method

${method.map((s, i) => `${i + 1}. ${s}`).join('\n')}

## Checks

${bullets(checks.length ? checks : ['Re-read the result against the brief before calling it done.', 'Name anything the brief asked for that the result does not cover.'])}

## Boundaries

${bullets(boundaries.length ? boundaries : ['Stay inside the task the brief describes; anything beyond it is a new task, not an extension of this one.'])}
`;
  writeFileSync(join(dir, 'SKILL.md'), md);
  const yaml = `name: ${name}\ntitle: "${title.replace(/"/g, "'")}"\ndescription: "${sentences(brief)[0]?.replace(/"/g, "'") ?? title}"\ncategory: "Kingmaker churn"\ninclude_in_prompt: true\n`;
  writeFileSync(join(dir, 'skill.yaml'), yaml);
  return { result: { wrote: [join(dir, 'SKILL.md'), join(dir, 'skill.yaml')] } };
}

// ---------------------------------------------------------------- agent-mint
function agentMint(job, { home }) {
  const s = job.spec ?? {};
  const { name, description, purpose } = s;
  if (!slugOk(name)) throw new Error(`agent-mint needs a slug name, got ${JSON.stringify(name)}`);
  if (!description || !purpose) throw new Error('agent-mint needs spec.description and spec.purpose');
  const methods = s.methods?.length ? s.methods : ['Work the task in the order the brief states it, recording what each step produced.'];
  const decisions = s.decisions?.length ? s.decisions : ['When two readings of the brief are possible, take the narrower one and name the ambiguity in the report.'];
  const failures = s.failures?.length ? s.failures : ['A step that cannot be completed is reported as failed with its reason, never papered over.'];
  const boundaries = s.boundaries?.length ? s.boundaries : ['Stay inside the brief; reserved acts are never this agent\'s to perform.'];
  const output = s.output ?? 'A short report: what was done, what was produced, and anything left open.';
  const dir = join(resolveTarget(home, job.outputTarget), name);
  mkdirSync(dir, { recursive: true });
  const md = `---
name: "${name}"
description: "${description.replace(/"/g, "'")}"
metadata: { "includeInPrompt": true }
---

# ${name.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')}

## Purpose

${purpose}

## Operating method

${methods.map((m, i) => `${i + 1}. ${m}`).join('\n')}

## Decision rules

${bullets(decisions)}

## Failure handling

${bullets(failures)}

## Boundaries

${bullets(boundaries)}

## Output contract

${output}
`;
  writeFileSync(join(dir, 'AGENT.md'), md);
  return { result: { wrote: [join(dir, 'AGENT.md')] } };
}

// ------------------------------------------------------------- library-index
function collectDefinitions(dir, depth = 0, out = []) {
  if (depth > 4 || !existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collectDefinitions(path, depth + 1, out);
    else if (entry.name === 'SKILL.md' || entry.name === 'AGENT.md') out.push(path);
  }
  return out;
}

function definitionName(path, text) {
  if (path.endsWith('AGENT.md')) {
    const m = text.match(/^name:\s*"?([^"\n]+)"?/m);
    return m ? m[1].trim() : path;
  }
  const m = text.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : path;
}

function libraryIndex(job, { home }) {
  const dir = resolveTarget(home, job.outputTarget);
  const files = collectDefinitions(dir).filter((f) => !f.endsWith(join('library', 'INDEX.md')));
  const entries = files.map((f) => {
    const text = readFileSync(f, 'utf8');
    return { name: definitionName(f, text), kind: f.endsWith('AGENT.md') ? 'agent' : 'skill', path: f };
  });
  const index = `# Library index\n\n${entries.map((e) => `- ${e.name} (${e.kind}) — ${e.path}`).join('\n')}\n`;
  writeFileSync(join(dir, 'INDEX.md'), index);
  return { result: { indexed: entries.length, entries, indexFile: join(dir, 'INDEX.md') } };
}

// --------------------------------------------------------------- format-gate
export const AGENT_REQUIRED_SECTIONS = Object.freeze(['Purpose', 'Operating method', 'Decision rules', 'Failure handling', 'Boundaries', 'Output contract']);
export const FABRICATED_CLAIM_MARKERS = Object.freeze(['guaranteed', '100%', 'world-class', 'best-in-class', 'revolutionary', 'unmatched', 'lorem ipsum']);
const PLACEHOLDER = /(<[a-z][^>]*>|\bTODO\b|\bTBD\b|\bFIXME\b)/;

export function validateDefinition(path) {
  const text = readFileSync(path, 'utf8');
  const errors = [];
  if (PLACEHOLDER.test(text)) errors.push('placeholder text present');
  for (const marker of FABRICATED_CLAIM_MARKERS) {
    if (text.toLowerCase().includes(marker)) errors.push(`fabricated-claim marker present: ${JSON.stringify(marker)}`);
  }
  if (path.endsWith('AGENT.md')) {
    if (!/^---\n[\s\S]*?\n---/.test(text)) errors.push('missing YAML frontmatter');
    if (!/^name:\s*"?.+"?$/m.test(text)) errors.push('frontmatter missing name');
    if (!/^description:\s*"?.+"?$/m.test(text)) errors.push('frontmatter missing description');
    if (!/includeInPrompt/.test(text)) errors.push('frontmatter missing metadata.includeInPrompt');
    for (const section of AGENT_REQUIRED_SECTIONS) {
      if (!new RegExp(`^## ${section}$`, 'm').test(text)) errors.push(`missing required section: ${section}`);
    }
  } else {
    if (!/^# .+$/m.test(text)) errors.push('missing # title');
    const sections = (text.match(/^## .+$/gm) ?? []).length;
    if (sections < 3) errors.push(`only ${sections} ## sections — the estate format carries at least 3`);
  }
  if (statSync(path).size < 200) errors.push('definition is under 200 bytes — too thin for the estate format');
  return { path, ok: errors.length === 0, errors };
}

function formatGate(job, { home }) {
  const dir = resolveTarget(home, job.outputTarget);
  const files = collectDefinitions(dir);
  if (!files.length) return { fail: `format-gate found no SKILL.md/AGENT.md under ${dir}`, result: { checked: 0, verdicts: [] } };
  const verdicts = files.map(validateDefinition);
  const bad = verdicts.filter((v) => !v.ok);
  const result = { checked: verdicts.length, passed: verdicts.length - bad.length, failed: bad.length, verdicts };
  if (bad.length) return { fail: `format-gate: ${bad.length}/${verdicts.length} definitions failed validation`, result };
  return { result };
}

export const HANDLERS = Object.freeze({
  'skill-mint': skillMint,
  'agent-mint': agentMint,
  'library-index': libraryIndex,
  'format-gate': formatGate,
});
