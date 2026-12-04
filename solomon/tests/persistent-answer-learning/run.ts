#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-persistent-answer-learning-');

async function main(): Promise<void> {
  const harness = createResultsHarness('PERSISTENT ANSWER LEARNING');
  harness.start();
  await bootstrapMetaGovernanceStorage();
  const { recordGovernedMemory } = await import('../../server/src/storage/memory.js');
  const { buildGroundedInformationalResult } = await import('../../server/src/intelligence/informational-engine.js');

  recordGovernedMemory({
    tenantId: 'primary', userId: 'local-owner', type: 'source_memory',
    source: 'web-question:clover-inventory-sync', confidence: 0.8,
    provenance: 'GOVERNED_WEB_QUESTION_CONTEXT',
    tags: ['web-question', 'keyword-context', 'clover', 'inventory', 'sync'],
    content: {
      question: 'How does Clover inventory sync work?',
      keywords: ['clover', 'inventory', 'sync'],
      answerSummary: 'Clover inventory synchronization uses item records and modifier groups. Retained evidence says changes should be reconciled against a fresh merchant snapshot before a write.',
      searchedAt: new Date().toISOString(),
      sources: [{ title: 'Clover inventory documentation', url: 'https://docs.clover.com/docs/inventory' }],
      selectedPassages: [{ text: 'Inventory items are represented as merchant-scoped records.', url: 'https://docs.clover.com/docs/inventory' }],
    },
  });

  let webCalls = 0;
  const grounder = async (query: string) => {
    webCalls += 1;
    return { grounded: false, query, reason: 'fixture live research invoked', unread: [] } as never;
  };
  const classification = { type: 'INFORMATIONAL', confidence: 0.9, signals: [] } as never;
  const retained = await buildGroundedInformationalResult({ query: 'How does Clover inventory sync work?', tenantId: 'primary', userId: 'local-owner' } as never, classification, grounder);
  harness.check('PAL-01 retained grounded context becomes a real pre-search answer rung after restart-safe storage', retained.framework === 'informational-learned-source-memory' && webCalls === 0, `${retained.framework}/web=${webCalls}`);
  harness.check('PAL-02 learned answer retains source proof and declares that it is not fresh research', (retained.sources?.[0]?.url ?? '') === 'https://docs.clover.com/docs/inventory' && retained.keyRisks.some((risk) => /not a fresh web check/i.test(risk)), `${retained.sources?.length ?? 0} source(s)`);

  const current = await buildGroundedInformationalResult({ query: 'What is the latest current Clover inventory sync behavior?', tenantId: 'primary', userId: 'local-owner' } as never, classification, grounder);
  harness.check('PAL-03 current/latest intent bypasses learned memory and ventures onto the live web', webCalls === 1 && current.framework !== 'informational-learned-source-memory', `${current.framework}/web=${webCalls}`);

  // PAL-04 a snippet-only answer stored BEFORE the weak-grounding rule is never re-served.
  recordGovernedMemory({
    tenantId: 'primary', userId: 'local-owner', type: 'source_memory',
    source: 'web-question:qwen-abliterated-model', confidence: 0.6,
    provenance: 'GOVERNED_WEB_QUESTION_CONTEXT',
    tags: ['web-question', 'keyword-context', 'qwen', 'abliterated', 'model', 'license'],
    content: {
      question: 'Who publishes the qwen abliterated model and what is its license?',
      keywords: ['publishes', 'qwen', 'abliterated', 'model', 'license'],
      answerSummary: 'Aug 21, 2026 ...... [1] I read 1 page(s) — search-result summaries only; full article bodies were not read.',
      searchedAt: new Date().toISOString(),
      sources: [{ title: 'Some blog', url: 'https://blog.example/qwen' }],
      selectedPassages: [{ text: 'Aug 21, 2026 ...', url: 'https://blog.example/qwen' }],
    },
  });
  const callsBefore = webCalls;
  const weakStored = await buildGroundedInformationalResult({ query: 'Who publishes the qwen abliterated model and what is its license?', tenantId: 'primary', userId: 'local-owner' } as never, classification, grounder);
  harness.check('PAL-04 a stored snippet-only answer is not re-served — live research runs instead', webCalls === callsBefore + 1 && weakStored.framework !== 'informational-learned-source-memory', `${weakStored.framework}, webCalls=${webCalls - callsBefore}`);

  // PAL-05 a NEW snippet-only grounding is shown but not LEARNED: asking again researches again.
  const snippetQuestion = 'Which regional carrier flies the Phoenix to Flagstaff route?';
  let snippetCalls = 0;
  const snippetGrounder = async (query: string) => {
    snippetCalls += 1;
    return {
      grounded: true, query, unread: [], belowStrictFloor: true,
      passages: [{ text: 'Contour Airlines operates flights between Phoenix and Flagstaff.', url: 'https://travel.example/pff', title: 'Regional routes', score: 3, belowStrictFloor: true }],
      sources: [{ url: 'https://travel.example/pff', title: 'Regional routes' }],
      injectionWarnings: [], searchProvider: 'stub', compiledSearchQuery: query, searchKeywords: [], counterQueries: [], counterHitsRejected: 0,
      sourceMix: 'one site — search-result summaries only; full article bodies were not read.', searchedForCounterEvidence: false,
    } as never;
  };
  await buildGroundedInformationalResult({ query: snippetQuestion, tenantId: 'primary', userId: 'local-owner' } as never, classification, snippetGrounder);
  const again = await buildGroundedInformationalResult({ query: snippetQuestion, tenantId: 'primary', userId: 'local-owner' } as never, classification, snippetGrounder);
  harness.check('PAL-05 a snippet-only grounding is not learned — the same question researches again', snippetCalls === 2 && again.framework !== 'informational-learned-source-memory', `${again.framework}, calls=${snippetCalls}`);
  harness.finish();
}

main().catch((error) => { console.error(error); process.exit(1); });
