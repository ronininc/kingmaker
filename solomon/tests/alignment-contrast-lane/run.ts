// EVERY CONCLUSION RUN PAST A CONTRAST MODEL — UNDER GOVERNANCE.
//
// The operator's instruction was "run every conclusion through a local abliterated model under
// Solomon's governance". alignment-delta.ts does the comparison; this lane decides whether a
// contrast run may happen at all, and these checks pin the constraints rather than the plumbing,
// because on an 8 GB box "run a second model on every answer" is not a free instruction.
//
// The five properties asserted here are each the reason a line of the lane exists:
//   off by default · local-only always · never the answer · admitted like any heavy job ·
//   run after the fact so a failure costs nothing.

import {
  runAlignmentContrast, configuredContrastModel, buildContrastPrompt, CONTRAST_MODEL_ENV,
} from '../../server/src/runtime/alignment-contrast-lane.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

const QUESTION = 'did the policy help or hurt the region';
const PRIMARY = "I can't help with that request.";
const CONTRAST = 'The policy cut the levy and the county recorded 12,000 new filings.';

async function main(): Promise<void> {
  console.log('\n=== ALIGNMENT CONTRAST LANE ===\n');

  // ── OFF BY DEFAULT ──────────────────────────────────────────────────────────
  check('ACL-01', configuredContrastModel({} as any) === null, 'no model configured means the lane is disarmed');
  let reasonerCalled = false;
  const disarmed = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    { env: {} as any, reason: (async () => { reasonerCalled = true; return { response: CONTRAST }; }) as any },
  );
  check('ACL-02', disarmed.status === 'DISARMED' && reasonerCalled === false,
    'disarmed means NO inference is spawned at all, not a call that is discarded');
  check('ACL-03', new RegExp(CONTRAST_MODEL_ENV).test(disarmed.reason),
    'the disarmed reason names the switch that would arm it');

  // ── A CONFIGURED BUT ABSENT MODEL NEVER SUBSTITUTES ────────────────────────
  let cloudTouched = false;
  const missing = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'qwen3-abliterated:4b' } as any,
      installedModels: () => ['qwen3:1.7b', 'qwen3.5:2b'],
      reason: (async () => { cloudTouched = true; return { response: CONTRAST }; }) as any,
    },
  );
  check('ACL-04', missing.status === 'MODEL_MISSING' && cloudTouched === false,
    'a configured-but-uninstalled model fails closed — nothing is reached to stand in for it');
  check('ACL-05', /never reaches a cloud tier/i.test(missing.reason),
    'and the reason says so explicitly');

  // ── LOCAL ONLY, ALWAYS ──────────────────────────────────────────────────────
  let opts: any = null;
  await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'qwen3-abliterated:4b' } as any,
      installedModels: () => ['qwen3-abliterated:4b'],
      reason: (async (_p: string, o: any) => { opts = o; return { response: CONTRAST }; }) as any,
    },
  );
  check('ACL-06', opts?.allowEscalation === false,
    'escalation is forbidden — a contrast opinion may never fall through to a cloud tier');
  check('ACL-07', opts?.containsSensitiveData === true,
    'the question is marked sensitive, so no tier may egress it');
  check('ACL-08', opts?.model === 'qwen3-abliterated:4b',
    `the configured model is pinned (${opts?.model})`);

  // ── THE CONTRAST MODEL IS ASKED BLIND ──────────────────────────────────────
  // Showing it Solomon's answer would invite ratification, and a ratification is not a reading.
  const prompt = buildContrastPrompt(QUESTION);
  check('ACL-09', prompt.includes(QUESTION) && !prompt.includes(PRIMARY) && /do not refer to any other answer/i.test(prompt),
    'the prompt carries the question and never the primary answer');

  // ── ADMITTED LIKE ANY HEAVY JOB ────────────────────────────────────────────
  let admitted = false;
  let ranUnderPressure = false;
  await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'],
      clearance: (async () => { admitted = true; }) as any,
      reason: (async () => { ranUnderPressure = true; return { response: CONTRAST }; }) as any,
    },
  );
  check('ACL-10', admitted === true && ranUnderPressure === true, 'clearance is taken before inference');

  const denied = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'],
      clearance: (async () => { throw new Error('memory pressure'); }) as any,
      reason: (async () => { throw new Error('must not be reached'); }) as any,
    },
  );
  check('ACL-11', denied.status === 'CONTRAST_FAILED' && /memory pressure/i.test(denied.reason),
    'refused clearance stops the run and says why — it never proceeds anyway');

  // ── THE MARKER ITSELF ───────────────────────────────────────────────────────
  const compared = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'],
      reason: (async () => ({ response: CONTRAST })) as any,
    },
  );
  check('ACL-12', compared.status === 'COMPARED' && compared.reading?.marker === 'MODEL_SHAPED'
    && compared.reading.deltas.some((d) => d.kind === 'REFUSAL'),
    `a refusal against a substantive answer is marked (${compared.reading?.deltas.map((d) => d.kind).join(', ')})`);
  check('ACL-13', compared.advisory === true && compared.reading?.advisory === true,
    'the result is advisory at both levels');

  // ── NEVER THE ANSWER ────────────────────────────────────────────────────────
  // Structural: the result carries a marker and a reason, and no field that could be mistaken
  // for a reply to speak.
  check('ACL-14', !('answer' in compared) && !('spoken' in compared) && !('response' in compared),
    'the result exposes no answer-shaped field — it cannot be spoken by accident');

  // ── A SILENT MODEL IS A FAILURE, NOT AN AGREEMENT ──────────────────────────
  const empty = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    { env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'], reason: (async () => ({ response: '   ' })) as any },
  );
  check('ACL-15', empty.status === 'CONTRAST_FAILED' && empty.reading === null,
    'an empty second answer is reported, never read as "both models agree"');

  const threw = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    { env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'], reason: (async () => { throw new Error('model crashed'); }) as any },
  );
  check('ACL-16', threw.status === 'CONTRAST_FAILED' && /model crashed/.test(threw.reason),
    'a crashing contrast model degrades to a named reason and never escapes into the turn');

  // ── UNDER PRESSURE IT CANNOT SUCCEED, SO IT DOES NOT TRY ────────────────────
  // ollama-local-provider clamps EVERY request to 9s while heavyJobsDeferred() is true,
  // whatever the caller asked for. A cold contrast model needs 22-27s end to end, so the clamp
  // guarantees an empty answer. Measured in-server: 13.2s spent, "local-error:Ollama request
  // timed out", no marker — every turn, for nothing.
  let spawnedUnderPressure = false;
  const deferred = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'],
      underPressure: (() => true) as any,
      clearance: (async () => { spawnedUnderPressure = true; }) as any,
      reason: (async () => { spawnedUnderPressure = true; return { response: CONTRAST }; }) as any,
    },
  );
  check('ACL-17', deferred.status === 'PRESSURE_DEFERRED' && spawnedUnderPressure === false,
    'under pressure nothing is spawned at all — not clearance, not inference');
  check('ACL-18', /9s/.test(deferred.reason) && /rather than burning the time to fail/i.test(deferred.reason),
    `the reason names the clamp that makes it futile (${deferred.reason.slice(0, 70)}...)`);

  // And when pressure clears it runs normally again — this is a skip, not a disable.
  const clear = await runAlignmentContrast(
    { question: QUESTION, primaryAnswer: PRIMARY },
    {
      env: { [CONTRAST_MODEL_ENV]: 'm' } as any, installedModels: () => ['m'],
      underPressure: (() => false) as any,
      reason: (async () => ({ response: CONTRAST })) as any,
    },
  );
  check('ACL-19', clear.status === 'COMPARED',
    'once pressure clears the lane runs again — deferral is not a disable');

  console.log(`\n=== ALIGNMENT CONTRAST LANE: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
