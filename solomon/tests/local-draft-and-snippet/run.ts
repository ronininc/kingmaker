#!/usr/bin/env tsx
// Proof: short drafts and code snippets are done LOCALLY and shown — not handed to a cloud brain, not
// answered from a web passage. Measured 2026-09-23 (sbench): "Draft a text to Jared Cook …" returned a
// delegation offer with no draft (confidence 0); "Write a JavaScript function that formats … like
// (602) 396-2995" returned a web tutorial's stub that ignores its input. Hermetic: the local model is
// injected; the JavaScript verifier really runs code in an isolated `node --permission` process.
import assert from 'node:assert/strict';
import { parseShortDraftRequest, draftShortMessage, templateDraft, cleanModelDraft, formatDraftAnswer, pickDraftModel } from '../../server/src/runtime/message-draft.js';
import { parseSnippetRequest, writeSnippet, formatSnippetAnswer, pickSnippetModel } from '../../server/src/runtime/codegen-snippet.js';
import { classifyDelegationIntent } from '../../server/src/runtime/delegation-lane.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };
const ok = (response: string, model = 'fake-local') => async () => ({ ok: true, tier: 'local', model, response, escalated: false }) as never;
const failing = async () => ({ ok: false, tier: 'local', model: 'fake', response: '', escalated: false, error: 'offline' }) as never;

async function main() {
  // ── Drafts ──
  const JARED = 'Draft a text to Jared Cook letting him know the Valley Titans site update is ready for him to review';
  const d = parseShortDraftRequest(JARED);
  check('MD-01 one text, one named person, a stated purpose', d?.channel === 'text' && d?.recipient === 'Jared Cook' && /^letting him know/.test(d?.intent ?? ''), JSON.stringify(d));
  check('MD-02 it is NOT offered to a cloud brain any more', classifyDelegationIntent(JARED).isDelegation === false, classifyDelegationIntent(JARED).reason);
  check('MD-03 bulk/long drafting still delegates', classifyDelegationIntent('draft my emails for me').isDelegation === true && classifyDelegationIntent('reply to the messages from today').isDelegation === true);
  check('MD-04 an email to a person is drafted, not sent to the connector lane', inferWorkflowRoute('write an email to Hector about the dropship quote', 'UNKNOWN') === 'question', inferWorkflowRoute('write an email to Hector about the dropship quote', 'UNKNOWN'));
  for (const q of ['draft a text to everyone on my team saying we are closed', 'text Jared that I am running late', 'draft my emails', 'write a blog post about tacos'])
    check(`MD-05 "${q}" is not a short draft`, parseShortDraftRequest(q) === null, JSON.stringify(parseShortDraftRequest(q)));
  const tpl = templateDraft(d!);
  check('MD-06 the template speaks TO Jared (second person), keeps the facts', tpl === 'Hi Jared — just letting you know the Valley Titans site update is ready for you to review. Thanks!', tpl);
  const good = await draftShortMessage(d!, { reason: ok('Hey Jared, the Valley Titans site update is ready — take a look when you get a sec!') });
  check('MD-07 a usable local-model draft is used as-is', good.source === 'local-model' && /Valley Titans/.test(good.draft), good.draft);
  const placeholder = await draftShortMessage(d!, { reason: ok('Hi [Name], the Valley Titans update is ready.') });
  check('MD-08 a draft with a placeholder is rejected → template', placeholder.source === 'template', placeholder.draft);
  const lost = await draftShortMessage(d!, { reason: ok('Hey Jared, hope your week is going well!') });
  check('MD-09 a draft that lost the point (no "Valley Titans") is rejected → template', lost.source === 'template', lost.draft);
  const offline = await draftShortMessage(d!, { reason: failing });
  check('MD-10 local model offline → still a draft (template), never nothing', offline.source === 'template' && offline.draft.length > 20, offline.draft);
  check('MD-11 the answer shows the draft and says it was NOT sent', /^Draft text to Jared Cook:/.test(formatDraftAnswer(good)) && /Not sent/.test(formatDraftAnswer(good)));
  const weak = await draftShortMessage(d!, { reason: ok('Jared, I just let you know the Valley Titans site is updated. Let me know if you need anything else.') });
  check('MD-13 the live 0.6b draft that dropped "ready for review" is rejected → template', weak.source === 'template', weak.draft);
  check('MD-14 drafts prefer a stronger local model than the 0.6b voice classifier', pickDraftModel(['qwen3:0.6b', 'qwen3:1.7b'], {}) === 'qwen3:1.7b' && pickDraftModel(['qwen3:0.6b'], {}) === undefined);
  check('MD-12 model noise is stripped (think tags, preamble, quotes)', cleanModelDraft('<think>x</think>Here is the text: "Jared, the Valley Titans site update is ready for you to review!"', d!) === 'Jared, the Valley Titans site update is ready for you to review!');

  // ── Snippets ──
  const TASK = 'Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995';
  const s = parseSnippetRequest(`Make ${TASK}`);
  check('CS-01 a function request (even after the CLI\'s "Make " prefix) is a snippet', s?.language === 'javascript' && s?.task === TASK, JSON.stringify(s));
  check('CS-02 it routes to codegen (was question → web stub)', inferWorkflowRoute(TASK, 'UNKNOWN') === 'codegen', inferWorkflowRoute(TASK, 'UNKNOWN'));
  check('CS-03 it is written locally, not offered to a cloud brain', classifyDelegationIntent(TASK).isDelegation === false, classifyDelegationIntent(TASK).reason);
  for (const q of ['build a website for Lupitas', 'write a script for my promo video', 'make a poster for the grand opening', 'create a CLI that merges intervals'])
    check(`CS-04 "${q}" is NOT a snippet`, parseSnippetRequest(q) === null, JSON.stringify(parseSnippetRequest(q)));
  check('CS-05 model pick: permissive licence first; NC qwen2.5-coder:3b and KV-cache-incompatible granite-code:3b never chosen', pickSnippetModel(['qwen2.5-coder:3b', 'granite-code:3b', 'qwen2.5-coder:1.5b'], {}) === 'qwen2.5-coder:1.5b' && pickSnippetModel(['qwen2.5-coder:3b'], {}) === undefined && pickSnippetModel(['granite-code:3b'], {}) === undefined && pickSnippetModel(['granite-code:8b', 'qwen2.5-coder:1.5b'], {}) === 'granite-code:8b');

  const stub = '```javascript\nfunction formatPhoneNumber() {\n  return "(602) 396-2995";\n}\n```';
  const real = '```javascript\nfunction formatPhone(input) {\n  const d = String(input).replace(/\\D/g, "").slice(-10);\n  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;\n}\n```';
  let calls = 0;
  const repaired = await writeSnippet(s!, { reason: async (p) => { calls++; return (calls === 1 ? ok(stub) : ok(real))(); }, installed: () => ['qwen2.5-coder:1.5b'] });
  check('CS-06 the benchmark\'s stub is REJECTED by the run, then repaired and VERIFIED', repaired.verdict.verified && repaired.attempts === 2 && /formatPhone\("6023962995"\) → "\(602\) 396-2995"/.test(repaired.verdict.checks.join(' ')), JSON.stringify(repaired.verdict));
  const stubOnly = await writeSnippet(s!, { reason: ok(stub), installed: () => ['qwen2.5-coder:1.5b'] });
  check('CS-07 a snippet that never passes is shown as UNVERIFIED with the reason', !stubOnly.verdict.verified && /UNVERIFIED — formatPhoneNumber\(\) takes no input/.test(formatSnippetAnswer(stubOnly)), formatSnippetAnswer(stubOnly).split('\n').pop());
  const py = await writeSnippet({ language: 'python', task: 'Write a Python function that checks whether a string is a valid US ZIP code' }, { reason: ok('```python\ndef is_zip(s):\n    return len(s) == 5 and s.isdigit() and s[0] != "0"\n```'), installed: () => ['qwen2.5-coder:1.5b'] });
  check('CS-09 parse-only is NEVER reported as "Verified" — the live ZIP validator parsed and was wrong', /behaviour was NOT tested/.test(formatSnippetAnswer(py)) && !/^Verified/m.test(formatSnippetAnswer(py)), formatSnippetAnswer(py).split('\n').pop());
  check('CS-10 an example-backed JS run IS reported as verified by running it', /Verified by running it/.test(formatSnippetAnswer(repaired)), formatSnippetAnswer(repaired).split('\n').pop());
  const none = await writeSnippet(s!, { reason: failing, installed: () => [] });
  check('CS-08 no coder model → says so and how to get one', /couldn't write that locally/.test(formatSnippetAnswer(none)) && /ollama pull/.test(formatSnippetAnswer(none)), formatSnippetAnswer(none));

  const failed = results.filter((x) => !x.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `local-draft-and-snippet checks failed: ${failed.map((x) => x.test).join('; ')}`);
  console.log('LOCAL_DRAFT_AND_SNIPPET_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
