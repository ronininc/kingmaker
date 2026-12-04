#!/usr/bin/env tsx
/**
 * SELF-ASSESSMENT ENGINE SUITE
 * Proves the cross-layer self-assessment reads each layer's REAL not-functional value, never
 * fabricates health, and reports honestly to Kingmaker only behind its flag.
 *
 * Deterministic + hermetic: injects env + stubs (Ollama down, NIM unconfigured), supplies only a
 * permissions desktop snapshot, and touches NO network/Ollama.
 *
 *   (a) weaknesses include the expected ids across grounding/inference/permissions
 *   (b) posture is DEGRADED or BLOCKED
 *   (c) layersUnknown includes voice (cross-process honesty)
 *   (d) focusWeaknesses ranks the relevant permissions row first
 *   (e) reportSelfAssessment is a no-op unless flagged; flagged => exactly one scrubbed alert
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/self-assessment/run.ts
 */
import { initDb } from '../../server/src/storage/db.js';
import { buildSelfAssessment, focusWeaknesses } from '../../server/src/runtime/self-assessment-engine.js';
import { reportSelfAssessment, readKingmakerFeed } from '../../server/src/runtime/kingmaker-alert-broadcast.js';
import type { OllamaLocalProviderStatus } from '../../server/src/runtime/ollama-local-provider.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

const ollamaDown = async (_options?: { timeoutMs?: number }): Promise<OllamaLocalProviderStatus> => ({
  ok: false,
  endpoint: 'http://localhost:11434',
  providerLane: 'LOCAL_PROVIDER_UNAVAILABLE',
  modelCount: 0,
  models: [],
  selectedModel: null,
  error: 'stubbed: ollama unavailable (test)',
});

async function main(): Promise<void> {
  console.log('\n===========================================================');
  console.log('  SELF-ASSESSMENT ENGINE SUITE');
  console.log('===========================================================\n');
  initDb();

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SOLOMON_SEARXNG_PORT: '',        // unset => grounding:searxng-unconfigured
    SOLOMON_TAVILY_API_KEY: '',       // absent => grounding:thin-news-lane
    NVIDIA_API_KEY: '',
    SOLOMON_NVIDIA_API_KEY: '',
    SOLOMON_STATIC_EMBEDDING_DIR: '/nonexistent/self-assessment-test/embeddings',
  };

  const assessment = await buildSelfAssessment({
    tenantId: 'sa-tenant',
    env,
    deps: { ollamaStatus: ollamaDown, nimConfigured: () => false },
    desktop: { permissions: { screen: 'settings_opened', microphone: 'granted', accessibility: 'prompted' } },
  });

  const ids = new Set(assessment.weaknesses.map((w) => w.id));
  const byId = (id: string) => assessment.weaknesses.find((w) => w.id === id);

  // ── SA-01: weaknesses non-empty + expected ids present ──
  check('SA-01a weaknesses non-empty', assessment.weaknesses.length > 0, String(assessment.weaknesses.length));
  check('SA-01b grounding:searxng-unconfigured present', ids.has('grounding:searxng-unconfigured'), [...ids].filter((i) => i.startsWith('grounding')).join(','));
  const inferenceHit = [...ids].some((i) => i.startsWith('inference:'));
  check('SA-01c inference:* present (ollama down / too-small)', inferenceHit, [...ids].filter((i) => i.startsWith('inference')).join(','));
  const acc = byId('permissions:accessibility');
  check('SA-01d permissions:accessibility present, status "prompted"', !!acc && acc.status === 'prompted', acc ? acc.status : 'absent');
  const scr = byId('permissions:screen');
  check('SA-01e permissions:screen present, status "settings_opened"', !!scr && scr.status === 'settings_opened', scr ? scr.status : 'absent');
  // microphone granted => NO weakness (all-green signal emits nothing)
  check('SA-01f microphone granted emits nothing', !ids.has('permissions:microphone'), ids.has('permissions:microphone') ? 'unexpected weakness' : 'clean');

  // ── SA-02: posture reflects severity floor ──
  check('SA-02 posture DEGRADED or BLOCKED', assessment.posture === 'DEGRADED' || assessment.posture === 'BLOCKED', assessment.posture);

  // ── SA-03: cross-process honesty — voice unreported (no desktop.voice) ──
  check('SA-03a layersUnknown includes voice', assessment.layersUnknown.includes('voice'), assessment.layersUnknown.join(','));
  check('SA-03b voice:unreported weakness emitted', ids.has('voice:unreported'), ids.has('voice:unreported') ? 'present' : 'absent');

  // ── SA-04: never-silent floor + narratable summary ──
  check('SA-04a deterministicSpoken non-empty', assessment.deterministicSpoken.trim().length >= 20, `${assessment.deterministicSpoken.slice(0, 80)}…`);
  check('SA-04b summaryText names posture', assessment.summaryText.includes(assessment.posture), assessment.summaryText.slice(0, 60));

  // ── SA-05: focusWeaknesses ranks the relevant permissions row first ──
  const focus = focusWeaknesses(assessment, 'why is accessibility not granted');
  check('SA-05 accessibility ranks first', focus.length > 0 && focus[0].id === 'permissions:accessibility', focus.map((w) => w.id).join(' > '));

  // ── SA-06: Kingmaker report is flag-gated + scrubbed ──
  const countSelfAssessment = () => readKingmakerFeed(undefined, 10_000).filter((a) => a.type === 'SELF_ASSESSMENT').length;
  delete process.env.SOLOMON_KINGMAKER_SELF_ASSESSMENT;
  const before = countSelfAssessment();
  reportSelfAssessment(assessment);
  const afterUnset = countSelfAssessment();
  check('SA-06a flag unset => no-op (outbox unchanged)', afterUnset === before, `before=${before} after=${afterUnset}`);

  process.env.SOLOMON_KINGMAKER_SELF_ASSESSMENT = '1';
  reportSelfAssessment(assessment);
  const afterOn = countSelfAssessment();
  check('SA-06b flag=1 => exactly one alert appended', afterOn === before + 1, `before=${before} afterOn=${afterOn}`);

  const newest = readKingmakerFeed(undefined, 10_000).filter((a) => a.type === 'SELF_ASSESSMENT')[0];
  const metaValues = newest ? Object.values(newest.metadata).map((v) => String(v)) : [];
  const noCustomerMarker = metaValues.length > 0 && metaValues.every((v) => !v.includes('[REDACTED'));
  check('SA-06c scrubbed metadata has no customer-data marker', noCustomerMarker, newest ? `keys=${Object.keys(newest.metadata).join(',')}` : 'no alert');
  check('SA-06d alert summary is posture + count', !!newest && newest.summary === `${assessment.posture}: ${assessment.weaknesses.length} weaknesses`, newest ? newest.summary : 'no alert');
  delete process.env.SOLOMON_KINGMAKER_SELF_ASSESSMENT;

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
