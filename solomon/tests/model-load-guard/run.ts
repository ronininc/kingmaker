#!/usr/bin/env tsx
// MODEL-LOAD-GUARD + VOICE PIN — the 8 GB host never asks Ollama to load something that will melt it,
// and a voice turn never loads a bigger reasoning model on the fly. Fake /api/ps + fake memory numbers;
// no Ollama, no model is loaded or unloaded by this test.

import assert from 'node:assert/strict';
import {
  decideModelLoad, guardOllamaModelLoad, modelLoadGuardConfig, parseDarwinAvailableBytes, normalizeModelTag,
  type ModelLoadGuardInput, type ResidentOllamaModel,
} from '../../server/src/runtime/ollama-model-load-guard.js';
import { voicePinnedModel, runInVoiceTurn, voiceModeActive, inVoiceTurnScope, voicePinEnabled, __resetVoiceModelPin } from '../../server/src/runtime/voice-model-pin.js';

let passed = 0;
const ok = (cond: boolean, label: string): void => { assert.ok(cond, label); passed += 1; };
const GB = 1e9;
const MiB = 1024 * 1024;

// Real on-disk sizes as /api/tags reports them on the operator's box (approximate).
const SIZES: Record<string, number> = {
  'qwen3:0.6b': 0.52 * GB,
  'qwen3:1.7b': 1.36 * GB,
  'qwen3.5:2b': 2.7 * GB,
  'qwen2.5-coder:3b': 1.93 * GB,
  'granite-code:3b': 2.0 * GB,
  'gemma4:e2b': 7.2 * GB,
  'nomic-embed-text:latest': 0.27 * GB,
};
const TOTAL = 8 * 1024 * MiB; // 8 GiB M3
const config = modelLoadGuardConfig({}, ['qwen3:0.6b']);
const input = (model: string, resident: ResidentOllamaModel[] | null, availableBytes: number | null = 5 * GB, pressureLevel: ModelLoadGuardInput['pressureLevel'] = 'normal'): ModelLoadGuardInput =>
  ({ model, resident, installedSizes: SIZES, totalBytes: TOTAL, availableBytes, pressureLevel, config });
const R = (...names: string[]): ResidentOllamaModel[] => names.map((name) => ({ name, sizeBytes: SIZES[name] }));

async function main(): Promise<void> {
  // ── (a) hard denylist / too large for this host ───────────────────────────────
  const gemma = decideModelLoad(input('gemma4:e2b', R('qwen3:0.6b'), 6 * GB));
  ok(!gemma.allow && gemma.reason === 'denylisted', `gemma4:e2b refused (${gemma.reason})`);
  ok(gemma.fallbackModel === 'qwen3:0.6b', 'gemma refusal falls back to the resident pinned model');
  const gemmaNoSize = decideModelLoad({ ...input('gemma4:e2b', null, null), installedSizes: {} });
  ok(!gemmaNoSize.allow, 'gemma4:e2b refused even with no size telemetry (its tag reads as "2b")');
  const huge = decideModelLoad(input('qwen3:8b', [], 6 * GB));
  ok(!huge.allow && huge.reason === 'too-large-for-host', `an 8b model (>40% of 8 GiB) refused (${huge.reason})`);
  ok(!decideModelLoad({ ...input('mystery:7b', []), config: modelLoadGuardConfig({ SOLOMON_MODEL_LOAD_DENYLIST: 'mystery:7b' }, ['qwen3:0.6b']) }).allow, 'env denylist honoured');

  // ── (b) memory headroom / OS pressure ─────────────────────────────────────────
  ok(decideModelLoad(input('qwen2.5-coder:3b', R('qwen3:0.6b'), 4 * GB)).allow, 'coder allowed when headroom is fine');
  const tight = decideModelLoad(input('qwen2.5-coder:3b', R('qwen3:0.6b'), 2.5 * GB));
  ok(!tight.allow && tight.reason === 'insufficient-headroom', `coder refused with ~2.5 GB available (${tight.reason})`);
  const pressured = decideModelLoad(input('qwen3.5:2b', R('qwen3:0.6b'), 6 * GB, 'warning'));
  ok(!pressured.allow && pressured.reason === 'memory-pressure', 'heavy model refused under OS memory-pressure warning');
  ok(!decideModelLoad(input('qwen3:1.7b', [], 6 * GB, 'critical')).allow, 'any non-pinned load refused at critical pressure');
  ok(decideModelLoad(input('qwen2.5-coder:3b', R('qwen3:0.6b'), null)).allow, 'unknown memory never blocks (fail-open on telemetry)');

  // ── (c) never two heavy models resident ───────────────────────────────────────
  const second = decideModelLoad(input('granite-code:3b', R('qwen3:0.6b', 'qwen3.5:2b'), 6 * GB));
  ok(!second.allow && second.reason === 'second-heavy-model', `second heavy model refused (${second.reason})`);
  ok(second.fallbackModel === 'qwen3:0.6b', 'second-heavy refusal falls back to the resident small model');
  const secondNoSmall = decideModelLoad(input('qwen2.5-coder:3b', R('qwen3.5:2b'), 6 * GB));
  ok(!secondNoSmall.allow && secondNoSmall.fallbackModel === 'qwen3.5:2b', 'with only a heavy resident, fallback is that resident model');
  ok(decideModelLoad(input('qwen3.5:2b', R('qwen3.5:2b', 'qwen3:0.6b'), 0.1 * GB)).allow, 'an already-resident heavy model is always admitted (loads nothing)');
  ok(decideModelLoad(input('qwen3:1.7b', R('qwen3.5:2b'), 5 * GB)).allow, 'a light model next to one heavy model is fine');
  ok(decideModelLoad(input('qwen2.5-coder:3b', null, 5 * GB)).allow, 'unknown residency skips the one-heavy rule');

  // ── allow the small pinned model ──────────────────────────────────────────────
  ok(decideModelLoad(input('qwen3:0.6b', [], 5 * GB)).allow, 'qwen3:0.6b allowed');
  ok(decideModelLoad(input('qwen3:0.6b', R('qwen3.5:2b'), 0.4 * GB)).allow, 'pinned 0.6b exempt from headroom (it is the floor)');
  ok(normalizeModelTag('llama3.2') === 'llama3.2:latest', 'untagged model normalises to :latest');

  // ── vm_stat available estimate ────────────────────────────────────────────────
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10000.\nPages active:                            200000.\nPages inactive:                           50000.\nPages speculative:                         2000.\nPages purgeable:                           1000.\n';
  ok(parseDarwinAvailableBytes(vm) === (10000 + 50000 + 2000 + 1000) * 16384, 'vm_stat available = free+inactive+speculative+purgeable');
  ok(parseDarwinAvailableBytes('garbage') === null, 'unreadable vm_stat → null (unknown)');

  // ── live wrapper with fake /api/ps + fake memory ──────────────────────────────
  const live = await guardOllamaModelLoad('gemma4:e2b', {
    endpoint: 'http://127.0.0.1:1', installedSizes: SIZES, pinnedModels: ['qwen3:0.6b'], caller: 'test',
    fetchResident: async () => R('qwen3:0.6b'),
    readMemory: async () => ({ totalBytes: TOTAL, availableBytes: 6 * GB, pressureLevel: 'normal' }),
  });
  ok(!live.allow && live.fallbackModel === 'qwen3:0.6b', 'live guard refuses gemma via fake /api/ps and logs it');
  const liveOk = await guardOllamaModelLoad('qwen3:0.6b', {
    endpoint: 'http://127.0.0.1:1', installedSizes: SIZES, pinnedModels: ['qwen3:0.6b'],
    fetchResident: async () => null,
    readMemory: async () => ({ totalBytes: TOTAL, availableBytes: 3 * GB, pressureLevel: 'normal' }),
  });
  ok(liveOk.allow, 'live guard admits 0.6b with /api/ps unreachable');

  // ── voice pin: reasoning stays on the resident small model in voice mode ──────
  const installed = Object.keys(SIZES);
  const pin = (requested: string, voiceActive: boolean, enabled = true) => voicePinnedModel(requested, { voiceActive, enabled, pinnedModel: 'qwen3:0.6b', installed });
  ok(pin('qwen3:1.7b', true).model === 'qwen3:0.6b', 'voice: decision model 1.7b re-routed to 0.6b');
  ok(pin('qwen3.5:2b', true).model === 'qwen3:0.6b', 'voice: qwen3.5:2b re-routed to 0.6b');
  ok(pin('qwen3:0.6b', true).pinned, 'voice: 0.6b stays and is marked pinned (long keep_alive)');
  ok(pin('qwen2.5-coder:3b', true).model === 'qwen2.5-coder:3b', 'voice: coder models are not re-routed (guard bounds them)');
  ok(pin('qwen3:1.7b', false).model === 'qwen3:1.7b', 'typed mode: model unchanged');
  ok(pin('qwen3:1.7b', true, false).model === 'qwen3:1.7b', 'pin disabled: model unchanged');
  ok(voicePinnedModel('qwen3:1.7b', { voiceActive: true, enabled: true, pinnedModel: 'qwen3:0.6b', installed: ['qwen3:1.7b'] }).model === 'qwen3:1.7b', 'pinned model not installed → no re-route');
  ok(voicePinEnabled({}) && !voicePinEnabled({ SOLOMON_VOICE_PIN_SMALL_MODEL: 'off' }), 'SOLOMON_VOICE_PIN_SMALL_MODEL defaults on, can be turned off');

  __resetVoiceModelPin();
  ok(!voiceModeActive(Date.now(), {}), 'no voice turn yet → voice mode inactive');
  let insideScope = false;
  let insideNested = false;
  await runInVoiceTurn(async () => {
    insideScope = inVoiceTurnScope();
    await new Promise((r) => setTimeout(r, 5));
    insideNested = await Promise.resolve().then(() => voiceModeActive(Date.now(), { SOLOMON_VOICE_ACTIVE_WINDOW_MS: '0' }));
  });
  ok(insideScope && insideNested, 'voice scope propagates through awaited work');
  ok(voiceModeActive(Date.now(), {}), 'voice mode stays active for the window after a voice turn');
  ok(!voiceModeActive(Date.now() + 120_000, {}), 'voice mode ends after the window');
  __resetVoiceModelPin();

  console.log(`model-load-guard: ${passed} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
