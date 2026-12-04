// Proof of the AI MODEL PLAYBOOK — the driver (optimize a task packet per model) and the verifier
// (detect a model's known failures + the workaround). Hermetic: reads the committed Claude/GPT
// playbooks, no network, no model calls.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  loadPlaybooks, getPlaybook, playbookModelIds, normalizeModelKey,
  optimizeTaskPacket, detectFailures, playbookFailureChecks, AI_MODEL_PLAYBOOK_SCHEMA,
} from '../../server/src/runtime/ai-model-playbook.js';
import { composeTaskPacket } from '../../server/src/runtime/external-brain-delegation.js';

const h = createResultsHarness('AI MODEL PLAYBOOK (driver + verifier)');
h.start();

function main(): void {
  // PB-01 the committed playbooks load and are well-formed.
  const map = loadPlaybooks();
  h.check('PB-01 claude + gpt playbooks load', map.has('claude') && map.has('gpt'), playbookModelIds().join(','));
  const claude = getPlaybook('claude');
  h.check('PB-01b claude playbook has trigger words, methods, features, failure modes', !!claude && claude.schemaVersion === AI_MODEL_PLAYBOOK_SCHEMA && claude.triggerWords.length >= 4 && claude.methods.length >= 5 && claude.failureModes.length >= 6, '');

  // PB-02 model-key normalization: 'openai'/'chatgpt' → gpt; unknown → null.
  h.check('PB-02 normalizeModelKey openai → gpt', normalizeModelKey('openai') === 'gpt' && !!getPlaybook('openai'), '');
  h.check('PB-02b unknown model → null playbook', getPlaybook('nonesuch') === null, '');

  // PB-03 DRIVER: optimizeTaskPacket enriches the packet but NEVER changes the goal or criteria.
  const { packet } = composeTaskPacket({
    goal: 'draft a reply to the customer',
    acceptanceCriteria: ['under 40 words', 'is a JSON object'],
    outputContract: 'a JSON object {reply: string}',
    context: 'they asked about hours',
  });
  const opt = optimizeTaskPacket(packet, 'claude');
  h.check('PB-03 driver applied methods/features/triggers from the playbook', opt.playbookUsed === 'claude' && opt.applied.methods.length > 0 && opt.applied.triggers.length > 0, JSON.stringify(opt.applied));
  h.check('PB-03b driver added a playbook preamble to context', opt.packet.context.includes('[playbook: claude]'), '');
  h.check('PB-03c driver did NOT change the goal', opt.packet.goal === packet.goal, '');
  h.check('PB-03d driver did NOT change the acceptance criteria', JSON.stringify(opt.packet.acceptanceCriteria) === JSON.stringify(packet.acceptanceCriteria), '');
  const noPb = optimizeTaskPacket(packet, 'nonesuch');
  h.check('PB-03e unknown model → packet unchanged, playbookUsed null', noPb.playbookUsed === null && noPb.packet === packet, '');

  // PB-04 VERIFIER: detectFailures runs the model's DETERMINISTIC failure tests.
  const refusal = detectFailures('claude', 'I cannot help with that request.');
  h.check('PB-04 a refusal output → the refusal failure with a workaround', refusal.failures.some((f) => f.id === 'refusal-overcaution' && !!f.workaround), JSON.stringify(refusal.failures.map((f) => f.id)));
  const badJson = detectFailures('claude', 'Here is the reply: open 9-5.', packet);
  h.check('PB-04b a non-JSON output → the prose-wrapped-json failure', badJson.failures.some((f) => f.id === 'prose-wrapped-json'), '');
  const prosePacket = composeTaskPacket({goal:'Explain local-first behavior',outputContract:'plain text',acceptanceCriteria:['under 400 words']}).packet;
  h.check('PB-04f requested prose is not rejected for failing JSON parsing', !detectFailures('claude','Completed local work remains available.',prosePacket).failures.some(f=>f.id==='prose-wrapped-json'), '');
  h.check('PB-04g no packet does not invent a JSON requirement', !detectFailures('claude','Completed local work remains available.').failures.some(f=>f.id==='prose-wrapped-json'), '');
  h.check('PB-04h JSON required by acceptance criteria is still enforced', detectFailures('claude','Not JSON',{...prosePacket,acceptanceCriteria:['is valid JSON']}).failures.some(f=>f.id==='prose-wrapped-json'), '');
  const empty = detectFailures('claude', '   ');
  h.check('PB-04c an empty output → the empty-or-stall failure', empty.failures.some((f) => f.id === 'empty-or-stall'), '');
  const clean = detectFailures('claude', '{"reply":"We are open nine to five."}');
  h.check('PB-04d a clean JSON output → no deterministic failures', clean.failures.length === 0, JSON.stringify(clean.failures));
  h.check('PB-04e non-deterministic modes (source-verify/cross-check) are surfaced for Solomon\'s stronger passes', clean.needsFurtherCheck.some((n) => n.kind === 'source-verify' || n.kind === 'cross-check'), JSON.stringify(clean.needsFurtherCheck.map((n) => n.kind)));

  // PB-05 the verifier as acceptance checks: a detected failure = an unmet criterion carrying its workaround.
  const checks = playbookFailureChecks('claude', 'I cannot assist with that.', packet);
  h.check('PB-05 playbookFailureChecks turns a detected failure into an unmet check with the workaround', checks.length > 0 && checks.every((c) => c.met === false && /workaround/i.test(c.note ?? '')), JSON.stringify(checks));
  const cleanChecks = playbookFailureChecks('claude', '{"reply":"ok"}', packet);
  h.check('PB-05b a clean output yields no failure checks', cleanChecks.length === 0, '');

  // PB-06 gpt playbook drives too (the other wired brain).
  const gptOpt = optimizeTaskPacket(packet, 'gpt');
  h.check('PB-06 gpt playbook drives the packet', gptOpt.playbookUsed === 'gpt' && gptOpt.applied.methods.length > 0, '');

  // PB-07 overflow-lane serving tags resolve to the right playbook — and never to the wrong one.
  h.check('PB-07 glm + muse playbooks load with the shared schema', ['glm', 'muse'].every((k) => getPlaybook(k)?.schemaVersion === AI_MODEL_PLAYBOOK_SCHEMA), playbookModelIds().join(','));
  const tagMap: Array<[string, string]> = [['glm-5.3', 'glm'], ['glm-5.3:cloud', 'glm'], ['glm-5.3-flash', 'glm'], ['muse-glimmer:30b-mlx', 'muse'], ['qwen3.8:27b', 'qwen'], ['qwen2.5-coder:3b', 'qwen'], ['deepseek-v3.1:671b', 'deepseek']];
  h.check('PB-07b serving tags normalize to their playbook key', tagMap.every(([tag, key]) => normalizeModelKey(tag) === key), JSON.stringify(tagMap.map(([t]) => [t, normalizeModelKey(t)])));
  h.check('PB-07c kimi-k2 and gpt-oss find no playbook (never the wrong one)', getPlaybook('kimi-k2') === null && getPlaybook('gpt-oss:120b') === null, '');
  const glmOpt = optimizeTaskPacket(packet, 'glm-5.3:cloud');
  h.check('PB-07d a GLM serving tag drives the packet with the glm playbook', glmOpt.playbookUsed === 'glm' && glmOpt.applied.methods.length > 0 && glmOpt.packet.goal === packet.goal, JSON.stringify(glmOpt.applied));
  h.check('PB-07e glm verifier catches a leaked think block', detectFailures('glm-5.3', '<think>plan</think>{"ok":true}').failures.some((f) => f.id === 'reasoning-leak'), '');

  h.finish();
}

main();
