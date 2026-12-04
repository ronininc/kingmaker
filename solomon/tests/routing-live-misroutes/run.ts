#!/usr/bin/env tsx
// ROUTING — the regex roots behind live misroutes (2026-10-05/06), fixed at the grammar, not patched per phrase.
//
//   1. The correction lane (isCorrectionOrComplaint → evidence-recall) matched ANY "instead of" / "rather than" and
//      any "do not <verb>": "should I use Stripe instead of Square?" and a Titan "plan only, do not generate assets"
//      request (live, three times) were answered "I don't have sources retained…". A correction now has to contrast
//      with something Solomon did; every real correction still lands on evidence recall.
//   2. "give a breakdown of your most recent failures" (live 2026-10-06) was researched on the web: a report-out of
//      Solomon's OWN failures is introspection.
//   3. "can you give me your system statuses?" (live) fell to the question lane: Solomon's own system status is the
//      live self-assessment (introspection).
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RT = mkdtempSync(join(tmpdir(), 'routing-live-misroutes-'));
mkdirSync(join(RT, 'data', 'sqlite'), { recursive: true });
process.env.NODE_ENV = 'test';
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');

let pass = 0;
const ok = (name: string, cond: unknown, detail = ''): void => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`); };

async function main(): Promise<void> {
  const wf = await import('../../server/src/runtime/governed-voice-workflow.ts');
  const route = (t: string) => wf.inferWorkflowRoute(t, 'UNKNOWN');

  // ── 1) corrections are corrections; "instead of" alone is not ────────────────────────────────────────────
  const notCorrections = [
    'should I use Stripe instead of Square?',
    'build me a site with Tailwind instead of Bootstrap',
    'Titan: describe a creative project twin for a short sci-fi game level. Plan only, do not generate assets.',
    'CodeGen: outline the build tree for a one-page website. Plan only, do not build anything yet.',
    'is there a free open source email verifier I can use for my CRM instead of paying millionverifier or zerobounce?',
    'I would rather than paying monthly just buy it outright — what does a lifetime license cost?',
  ];
  for (const t of notCorrections) ok(`RLM correction lane leaves an ordinary request alone: "${t.slice(0, 60)}"`, !wf.isCorrectionOrComplaint(t) && route(t) !== 'evidence-recall', route(t));
  ok('RLM a choice phrased with "instead of" is a decision', route('should I use Stripe instead of Square?') === 'decision');
  ok('RLM a build phrased with "instead of" is codegen', route('build me a site with Tailwind instead of Bootstrap') === 'codegen');
  const corrections = [
    'what the fuck, I wanted the articles, NOT the video generator',
    'why did you launch the video instead of showing the articles',
    'you launched the video instead of showing me the articles',
    'you made a poster instead of answering my question',
    "that's not what I asked for",
    'no I wanted the sources',
    'I said the articles, not the render',
    'stop doing that',
  ];
  for (const t of corrections) ok(`RLM a real correction still re-surfaces the evidence: "${t}"`, wf.isCorrectionOrComplaint(t) && route(t) === 'evidence-recall', route(t));
  ok('RLM "…, not launch my video generator" (the original footage) still recalls the evidence', route('show me the articles you used for evidence, not launch my video generator') === 'evidence-recall');
  // A negation that IS the whole request is a hold: it must never fall through to the engine it names (without the
  // hold clause "do not render it" routed to fabrication and "do not generate the video" to render).
  for (const t of ['do not render it', 'no, do not render that', 'do not generate the video', 'do not launch the render', 'please do not open safari', 'hey there, do not render it', 'do not create a poster, just tell me the price']) {
    ok(`RLM a stand-alone "do not <verb>" is a hold, never the engine it names: "${t}"`, wf.isCorrectionOrComplaint(t) && route(t) === 'evidence-recall', route(t));
  }
  // A complaint about what Solomon KEEPS doing is a correction too (it went to a fresh web search with the complaint
  // as the query, the exact failure this lane exists to stop).
  for (const t of ['you keep giving me research instead of answering', 'you are researching instead of answering me', "you're doing research instead of answering", 'you always search the web instead of answering']) {
    ok(`RLM a complaint about what you keep doing recalls the evidence: "${t}"`, wf.isCorrectionOrComplaint(t) && route(t) === 'evidence-recall', route(t));
  }
  for (const t of ["you're going to use Tailwind instead of Bootstrap", "if you're building it, use Tailwind instead of Bootstrap", 'can you build it with Tailwind instead of Bootstrap', 'are you using Stripe instead of Square?', 'plan only, do not generate assets']) {
    ok(`RLM an instruction or question addressed to you is not a correction: "${t}"`, !wf.isCorrectionOrComplaint(t) && route(t) !== 'evidence-recall', route(t));
  }

  // ── 2) a report-out of Solomon's own failures ─────────────────────────────────────────────────────────────
  for (const t of [
    'Solomon, please give a breakdown of your most recent failures to Claude.',
    'give me a summary of your recent errors',
    'summarize your last failures',
    'list your recent misroutes',
    'tell me about your latest crashes',
  ]) ok(`RLM introspection: "${t}"`, route(t) === 'introspection', route(t));
  for (const t of ['list the recent failures of my sales team', 'what were the biggest startup failures of 2025', 'make a video about your recent failures']) {
    ok(`RLM not Solomon's own failures, stays out of introspection: "${t}"`, route(t) !== 'introspection', route(t));
  }

  // ── 3) Solomon's own system status ───────────────────────────────────────────────────────────────────────
  for (const t of ['can you give me your system statuses?', 'what is the status of all your engines', 'how is your subsystem health']) {
    ok(`RLM self-assessment: "${t}"`, wf.isSelfAssessmentRequest(t) && route(t) === 'introspection', route(t));
  }
  for (const t of ["what's the status of my order", 'check the system status of the Clover terminal', 'what is the status of the deal with Valley Titans']) {
    ok(`RLM someone else's status stays out of introspection: "${t}"`, route(t) !== 'introspection', route(t));
  }

  console.log(`\nROUTING-LIVE-MISROUTES: ${pass}/${pass} checks passed.`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
