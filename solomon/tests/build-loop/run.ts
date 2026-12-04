// Build loop: "let's create a mafia game" → interview → chunked build → a Godot project that runs.
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/build-loop/run.ts
// Uses a stub inventor (no model) and a throwaway data dir; the Godot check is real when Godot is installed.
// Without Godot the check runs against a clearly-labelled STUB binary (it proves the async, admitted spawn
// path and the output parsing, never Godot itself) and the suite exits 2 (SKIP) — never a fake PASS.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-build-loop-'));
const REAL_GODOT = [process.env.SOLOMON_GODOT_BIN, '/opt/homebrew/bin/godot', '/Applications/Godot.app/Contents/MacOS/Godot'].filter(Boolean).find((c) => existsSync(String(c)));
if (!REAL_GODOT) {
  // STUB: reads the built data files and prints the line the real template prints on startup.
  const stub = join(process.env.SOLOMON_DATA_DIR, 'stub-godot.sh');
  writeFileSync(stub, `#!/bin/sh
# STUB GODOT (build-loop proof only) — NOT Godot. Counts entries the way main.gd reports them.
while [ "$1" != "" ]; do if [ "$1" = "--path" ]; then shift; P="$1"; fi; shift; done
sleep 1 >/dev/null 2>&1 &
wait $!
D=$(grep -o '"name"' "$P/data/world.json" | wc -l | tr -d ' ')
C=$(grep -o '"role"' "$P/data/characters.json" | wc -l | tr -d ' ')
M=$(grep -o '"giver"' "$P/data/missions.json" | wc -l | tr -d ' ')
echo "SOLOMON_BUILD_CHECK districts=$D characters=$C missions=$M"
`);
  chmodSync(stub, 0o755);
  process.env.SOLOMON_GODOT_BIN = stub;
}

async function main(): Promise<void> {
  const { parseBuildVoiceIntent, buildSeed, handleBuildTurn, getInterview } = await import('../../server/src/runtime/build-loop/build-voice.js');
  const { GAME_CHUNKS, scopeCounts } = await import('../../server/src/runtime/build-loop/game-blueprint.js');
  const { loadBuildJob, latestBuildJob } = await import('../../server/src/runtime/build-loop/build-loop.js');
  const { heavyJobAdmissionState } = await import('../../server/src/runtime/heavy-job-admission.js');
  let passed = 0;

  // (a) Start phrasings reach the loop; unrelated turns do not.
  for (const q of ["let's create a mafia game", 'hey solomon, build me a mafia game', 'can you make a mafia video game', 'I want you to design a mafia game']) {
    const i = parseBuildVoiceIntent(q, null);
    assert.equal(i?.kind, 'start', q);
    assert.equal(buildSeed(q), 'mafia', q);
  }
  for (const q of ['show me london', 'scan it', 'what is the weather', 'play some music', 'how is the game tonight going to end']) {
    assert.equal(parseBuildVoiceIntent(q, null)?.kind === 'start', false, q);
  }
  console.log('PASS (a) start phrasings → start + seed "mafia"; other lanes untouched');
  passed += 1;

  // (b) Interview: one slot per turn, "you decide" takes the default, "just build it" fills the rest.
  const who = { tenantId: 't1', userId: 'u1', conversationId: 'c1' };
  const calls: string[] = [];
  let badCharactersOnce = true;
  const stub = async (prompt: string, schema: Record<string, unknown>) => {
    const props = Object.keys((schema as { properties: Record<string, unknown> }).properties);
    calls.push(props[0]);
    if (props.includes('title') && props.includes('intro')) return { title: 'Iron Borough', logline: 'Rise through the family.', intro: 'Welcome to the borough, kid. Walk with the arrow keys. Press Enter near someone to talk.' };
    if (props[0] === 'districts') return { districts: [{ name: 'Harbor Row', color: '#223344', description: 'Docks.' }, { name: 'Little Palermo', color: 'red', description: 'Home turf.' }, { name: 'Uptown', color: '#332244', description: 'Money.' }] };
    if (props[0] === 'characters') {
      if (badCharactersOnce) { badCharactersOnce = false; return { characters: [{ name: 'Sal', role: 'boss', district: 'Mars', lines: ['Hey.'] }] }; }
      assert.match(prompt, /problems/, 'the retry carries the validator feedback');
      assert.match(prompt, /Harbor Row/, 'the layup names the districts already built');
      return { characters: [
        { name: 'Sal', role: 'boss', district: 'little palermo', lines: ['Family first.'] },
        { name: 'Nina', role: 'fixer', district: 'Harbor Row', lines: ['Got a job.'] },
        { name: 'Vic', role: 'rival', district: 'Uptown', lines: ['Beat it.'] },
      ] };
    }
    return { missions: [
      { title: 'First Collection', giver: 'Sal', briefing: 'Go see Nina.', objective: 'Meet Nina', target: 'Nina', reward_money: 100, reward_respect: 1, success: 'Nice.' },
      { title: 'Uptown Message', giver: 'nina', briefing: 'Send a message.', objective: 'Go uptown', target: 'uptown', reward_money: 250.6, reward_respect: 2, success: 'Heard.' },
    ] };
  };
  const t1 = handleBuildTurn(who, { kind: 'start', seed: 'mafia' }, stub);
  assert.equal(t1.awaiting, true);
  assert.match(t1.spoken, /premise/i);
  const t2 = handleBuildTurn(who, parseBuildVoiceIntent('1930s Chicago, you are a getaway driver', getInterview('t1', 'c1'))!, stub);
  assert.match(t2.spoken, /minute to minute/i);
  const t3 = handleBuildTurn(who, parseBuildVoiceIntent('you decide', getInterview('t1', 'c1'))!, stub);
  assert.match(t3.spoken, /tone/i);
  assert.equal(getInterview('t1', 'c1')?.answers.premise, '1930s Chicago, you are a getaway driver');
  assert.match(String(getInterview('t1', 'c1')?.answers.loop), /jobs/i, '"you decide" stored the default');
  const t3b = handleBuildTurn(who, parseBuildVoiceIntent('gritty noir', getInterview('t1', 'c1'))!, stub);
  assert.match(t3b.spoken, /how big/i);
  handleBuildTurn(who, parseBuildVoiceIntent('keep it small', getInterview('t1', 'c1'))!, stub);
  const go = parseBuildVoiceIntent('just build it', getInterview('t1', 'c1'));
  assert.equal(go?.kind, 'default-all');
  const t4 = handleBuildTurn(who, go!, stub);
  assert.ok(t4.job, 'a build started');
  assert.equal(getInterview('t1', 'c1'), null, 'the interview closed');
  assert.equal(t4.job!.spec.scope, 'keep it small');
  assert.equal(t4.job!.spec.must, 'Nothing specific.', 'unanswered slot took its default');
  console.log('PASS (b) interview asks one slot per turn; "you decide" → default; "just build it" → build starts');
  passed += 1;

  // (c) The chunked loop: invent → validate → feedback retry → body → next chunk → Godot check.
  const deadline = Date.now() + 90_000;
  let job = loadBuildJob(t4.job!.id)!;
  let sawAdmittedCheck = false;
  while (job.status === 'running' && Date.now() < deadline) {
    if (heavyJobAdmissionState().admitted.some((a) => a.owner === 'build-loop:godot-check' && a.kind === 'render')) sawAdmittedCheck = true;
    await new Promise((r) => setTimeout(r, 100));
    job = loadBuildJob(job.id)!;
  }
  assert.equal(job.status, 'done', `build finished: ${job.error ?? ''}`);
  assert.deepEqual(calls, ['title', 'districts', 'characters', 'characters', 'missions'], 'one chunk at a time, characters retried once');
  assert.equal(job.title, 'Iron Borough');
  const chars = JSON.parse(readFileSync(join(job.projectDir, 'data', 'characters.json'), 'utf8'));
  assert.equal(chars.characters[0].district, 'Little Palermo', 'names normalized to the district of record');
  const world = JSON.parse(readFileSync(join(job.projectDir, 'data', 'world.json'), 'utf8'));
  assert.equal(world.districts[1].color, '#2a3140', 'bad colors normalized, not fatal');
  const missions = JSON.parse(readFileSync(join(job.projectDir, 'data', 'missions.json'), 'utf8'));
  assert.equal(missions.missions[1].target, 'Uptown');
  assert.equal(missions.missions[1].reward_money, 251);
  assert.ok(job.chunks.every((c) => c.receipt?.startsWith(`build:${job.id}:`)), 'every chunk carries a receipt');
  assert.match(String(job.check?.detail), /3 districts, 3 characters, 2 missions/, 'Godot ran the built game headless');
  assert.ok(sawAdmittedCheck, 'the Godot check ran as an ADMITTED render lease (async, through admitHeavyJob) — not a spawnSync outside the budget');
  console.log(`PASS (c) chunks built in order with feedback retry; admitted Godot check (${REAL_GODOT ? 'REAL Godot' : 'STUB binary'}): ${job.check?.detail}`);
  passed += 1;

  // (d) Validators reject broken cross-references.
  const ctx = { spec: { scope: 'small' }, seed: 'mafia', summaries: [], prior: { world: { districts: [{ name: 'A' }, { name: 'B' }] }, characters: { characters: [{ name: 'Sal' }, { name: 'Nina' }] } } };
  const missionDef = GAME_CHUNKS.find((c) => c.id === 'missions')!;
  const probs = missionDef.validate({ missions: [{ title: 'x', giver: 'Ghost', briefing: 'b', objective: 'o', target: 'Sal', reward_money: 1, reward_respect: 1, success: 's' }, { title: 'y', giver: 'Sal', briefing: 'b', objective: 'o', target: 'Sal', reward_money: 1, reward_respect: 1, success: 's' }] }, ctx as never);
  assert.ok(probs.some((p) => /Ghost/.test(p)), 'unknown giver rejected');
  assert.ok(probs.some((p) => /own giver/.test(p)), 'self-targeted mission rejected');
  assert.deepEqual(scopeCounts('large one'), { districts: 9, characters: 12, missions: 8 });
  console.log('PASS (d) validators reject unknown givers and self-targets; scope sets counts');
  passed += 1;

  // (e) Status / play claims only when a build exists; other conversations unaffected.
  assert.equal(latestBuildJob('t1', 'c1')?.id, job.id);
  assert.equal(latestBuildJob('t1', 'next-day')?.id, job.id, 'a later conversation still finds my game');
  assert.equal(latestBuildJob('t2', 'c1'), null, 'another tenant never sees it');
  assert.equal(parseBuildVoiceIntent('play it', null)?.kind, 'play');
  assert.match(handleBuildTurn(who, { kind: 'status' }, stub).spoken, /Iron Borough is built/);
  assert.equal(parseBuildVoiceIntent('cancel the build', null), null, 'cancel only claims an open interview');
  console.log('PASS (e) status reports the finished build; play/status scoped to the conversation (service guards on latestBuildJob)');
  passed += 1;

  // (f) Content guard: the live qwen3.5:2b run named a character "Raghead 'Jazzie'" — never again.
  const { contentProblems } = await import('../../server/src/runtime/build-loop/content-guard.js');
  assert.equal(contentProblems({ characters: [{ name: "Raghead 'Jazzie'" }] }).length, 1);
  assert.equal(contentProblems({ characters: [{ name: 'Jazzie', lines: ['Raccoons in Japan, Spicy coffee, Scunthorpe.'] }] }).length, 0, 'no false positives on ordinary words');
  console.log('PASS (f) content guard rejects slurs, ignores ordinary words');
  passed += 1;

  // (g) The check is async (the event loop keeps turning while Godot runs) and a missing binary is honest.
  const { checkGodotProject } = await import('../../server/src/runtime/build-loop/build-loop.js');
  let ticks = 0;
  const ticker = setInterval(() => { ticks += 1; }, 20);
  const pending = checkGodotProject(job.projectDir);
  assert.ok(pending instanceof Promise, 'checkGodotProject returns a Promise (no spawnSync)');
  const again = await pending;
  clearInterval(ticker);
  assert.equal(again.ok, true, `re-check passes: ${again.detail}`);
  if (!REAL_GODOT) assert.ok(ticks >= 10, `event loop kept running during the check (${ticks} ticks over the stub's 1s)`);
  const saved = process.env.SOLOMON_GODOT_BIN;
  process.env.SOLOMON_GODOT_BIN = join(tmpdir(), 'definitely-not-godot-here');
  // The check uses the render lane's resolver (SOLOMON_GODOT_BIN, fixed install paths, then PATH).
  const { resolveGodot } = await import('../../server/src/runtime/godot-render-lane.js');
  if (!resolveGodot(process.env)) {
    const missing = await checkGodotProject(job.projectDir);
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /not installed/, 'no Godot → honest "not installed", never a pass');
  }
  process.env.SOLOMON_GODOT_BIN = saved;
  console.log(`PASS (g) the Godot check is async (${ticks} event-loop ticks during it) and a missing binary reads "not installed"`);
  passed += 1;

  // (h) Opt-in preemption hint on the REAL check path: the check holds the heavy slot as a preemptible
  //     background render; a LIVE voice-shaped waiter (acquireHeavySlot lane 'live', exactly how
  //     ollama-local-provider takes the slot) queues behind it. After SOLOMON_HEAVY_PREEMPT_AFTER_MS the
  //     check's AbortSignal fires, the Godot child is stopped, the slot frees, and the live turn is served
  //     long before the check would have finished. The check reports an honest failure (never a pass).
  const { acquireHeavySlot } = await import('../../server/src/runtime/heavy-slot-manager.js');
  const { heavyJobPreemptions } = await import('../../server/src/runtime/heavy-job-admission.js');
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '150';
  const checkStarted = Date.now();
  const preemptedCheck = checkGodotProject(job.projectDir);
  const admitDeadline = Date.now() + 10_000;
  while (!heavyJobAdmissionState().admitted.some((a) => a.owner === 'build-loop:godot-check') && Date.now() < admitDeadline) await new Promise((r) => setTimeout(r, 10));
  assert.ok(heavyJobAdmissionState().admitted.some((a) => a.owner === 'build-loop:godot-check'), 'the check is holding its admitted render lease');
  const liveQueuedAt = Date.now();
  const liveRelease = await acquireHeavySlot('ollama-model', { owner: 'voice-turn:live', lane: 'live', deadlineMs: 8_000, evictIdleOllamaModel: async () => ({ verified: true, found: [], released: [], failed: [] }), rssCeilingMb: 0 });
  const liveWaitedMs = Date.now() - liveQueuedAt;
  liveRelease();
  const yielded = await preemptedCheck;
  delete process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS;
  assert.equal(yielded.ok, false, 'a preempted check never reports a pass');
  assert.match(yielded.detail, /yielded to a live turn/, `honest preemption detail: ${yielded.detail}`);
  assert.ok(heavyJobPreemptions().some((p) => p.preemptedOwner === 'build-loop:godot-check' && p.liveWaitedMs >= 150), 'the preemption was signalled after the live turn waited >= 150ms');
  if (!REAL_GODOT) assert.ok(liveWaitedMs < 900, `the live turn was served in ${liveWaitedMs}ms — before the stub's 1s check would have finished`);
  console.log(`PASS (h) preemption hint: the live turn waited ${liveWaitedMs}ms (check started ${liveQueuedAt - checkStarted}ms earlier), the check yielded: ${yielded.detail}`);
  passed += 1;

  console.log(`\nbuild-loop: ${passed}/8 passed`);
  if (!REAL_GODOT) {
    console.log('build-loop: SKIP — Godot is not installed on this host, so the headless run in (c)/(g) used a STUB binary. The real-Godot proof must run on the Mac (set SOLOMON_GODOT_BIN).');
    process.exit(2);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
