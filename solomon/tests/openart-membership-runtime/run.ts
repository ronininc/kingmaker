/**
 * OPENART MEMBERSHIP RUNTIME
 *
 * Part 1 (hermetic, always runs): the discovery, login gate, task-selected model, credit quote and
 * zero-spend dry run are driven through the REAL runtime against a stand-in `openart` executable in a
 * temporary HOME. The stand-in logs every invocation, so the proof covers what Solomon asks the CLI
 * to do — in particular that nothing that could spend credits is ever run without operator
 * confirmation. It proves Solomon's side of the contract, not OpenArt's own CLI.
 *
 * Part 2 (real host): with the operator's real HOME and PATH, the official CLI must be found and, when
 * logged in, plan a zero-spend generation. Where the official CLI is not installed that part cannot
 * run, so the suite exits 2 (SKIP) with the reason instead of failing or faking a PASS.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { compileOpenArtDirection, openArtMembershipStatus, runOpenArtMembershipGeneration } from '../../server/src/runtime/openart-membership-runtime.js';
import { mediaEngineCatalog, MEDIA_ENGINE_POLICY } from '../../server/src/runtime/media-engine-catalog.js';

const manifest = {
  schemaVersion:'solomon-media-direction-v1' as const,
  title:'Ronin product reveal',
  humanDirection:{ source:'OPERATOR_RESPONSES' as const, domain:'media' as const, purposeAudience:'Prospective Ronin clients deciding whether the shop can execute premium fabrication.', meaningStory:'Reveal disciplined engineering through a restrained product moment.', visualTaste:'Dark machined-metal studio photography with controlled gold highlights.', mustHave:'The same machined part, low close camera and readable material detail.', mustAvoid:'Generic sci-fi clutter, fake labels and identity drift.', successTest:'The part reads as real machined metal and remains visually identical throughout.', complete:true as const, answeredAt:'2026-09-06T00:00:00.000Z' },
  output:{ kind:'video' as const, width:1920, height:1080, fps:24, durationMs:5_000, format:'mp4' },
  references:[],
  shots:[{ id:'shot-1', startMs:0, endMs:5_000, description:'A machined part rotates on a dark plinth', camera:{ shotSize:'close', angle:'low', movement:'slow orbit' }, performance:'measured reveal', lighting:'gold rim light', continuityKeys:['part'], referenceIds:[] }],
  audioTracks:[],
  continuity:{ subjects:['same machined part'], wardrobe:[], props:['dark plinth'], locations:['studio'], voiceLocks:[] },
  negativeConstraints:['no text distortion'],
};

// The runtime writes its dry-run plan folder under the data root; keep it out of the repo.
if (!process.env.SOLOMON_RUNTIME_ROOT) {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-openart-runtime-'));
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
}

let checks = 0;
function check(condition: unknown, message: string): void { assert.ok(condition, message); checks += 1; }
function openArtEngine() { return mediaEngineCatalog().find((item) => item.id === 'openart-membership'); }
async function rejection(promise: Promise<unknown>): Promise<string> {
  try { await promise; return ''; } catch (error) { return error instanceof Error ? error.message : String(error); }
}

// A stand-in for the official CLI: answers the three commands Solomon issues and logs every call.
const MODELS = [
  { id:'lite-video', displayName:'Lite Video', description:'Fast, cost-efficient drafts', modes:{ video:[{ mode:'text2video' }] } },
  { id:'cinema-pro', displayName:'Cinema Pro', description:'Flagship cinematic camera motion with consistent subjects', modes:{ video:[{ mode:'text2video' }, { mode:'image2video' }] } },
  { id:'poster-still', displayName:'Poster Still', description:'Accurate in-image text and layout', modes:{ image:[{ mode:'text2image' }] } },
];
const QUOTE = { model:'cinema-pro', mode:'text2video', credits:12 };
function installStandInCli(home: string, callLog: string): string {
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  const cli = join(bin, 'openart');
  writeFileSync(cli, `#!/bin/sh
# one log line per call: a multi-line prompt argument is folded onto that line
{ printf '%s' "$*" | tr '\\n' ' '; printf '\\n'; } >> '${callLog}'
case "$1 $2" in
  "model list") printf '%s' '${JSON.stringify(MODELS)}' ;;
  "model cost") printf '%s' '${JSON.stringify(QUOTE)}' ;;
  "generate video"|"generate image")
    for arg in "$@"; do if [ "$arg" = "--dry-run" ]; then printf '%s' '{"plan":"dry-run","creditsCharged":0}'; exit 0; fi; done
    echo "SPEND_ATTEMPT" >> '${callLog}'; exit 9 ;;
  *) echo "unknown command" >&2; exit 64 ;;
esac
`);
  chmodSync(cli, 0o755);
  return cli;
}
function calls(callLog: string): string[] {
  return existsSync(callLog) ? readFileSync(callLog, 'utf8').split('\n').filter(Boolean) : [];
}

async function hermeticProof(): Promise<void> {
  const realHome = process.env.HOME;
  const realPath = process.env.PATH;
  const realExplicit = process.env.SOLOMON_OPENART_BIN;
  const home = mkdtempSync(join(tmpdir(), 'solomon-openart-home-'));
  const callLog = join(home, 'openart-calls.log');
  process.env.HOME = home;
  delete process.env.SOLOMON_OPENART_BIN;
  // PATH deliberately omits ~/.local/bin, and any folder that holds a real `openart`.
  process.env.PATH = String(realPath ?? '').split(delimiter).filter((folder) => folder && !existsSync(join(folder, 'openart'))).join(delimiter);
  try {
    // (a) No CLI anywhere: nothing is claimed, and generation refuses before touching anything.
    const absent = openArtMembershipStatus();
    check(absent.binaryInstalled === false && absent.binaryPath === null, 'no CLI on disk is reported as not installed');
    check(openArtEngine()?.status === 'INSTALL_AVAILABLE', 'the media catalog offers an install, not a ready engine');
    check((await rejection(runOpenArtMembershipGeneration({ manifest, operatorConfirmed:true, dryRun:false }))) === 'OPENART_CLI_NOT_INSTALLED', 'generation without the CLI fails closed with OPENART_CLI_NOT_INSTALLED');

    // (b) CLI in ~/.local/bin only: found even though PATH omits it, but no login means no call at all.
    const cli = installStandInCli(home, callLog);
    const installed = openArtMembershipStatus();
    check(installed.binaryInstalled === true && installed.binaryPath === cli, 'official OpenArt CLI is discoverable from ~/.local/bin even when PATH omits it');
    check(installed.apiKeyRequired === false && installed.oauthCredentialPresent === false, 'membership auth is OAuth, not an API key, and is absent before login');
    check(openArtEngine()?.status === 'CLI_INSTALLED_LOGIN_REQUIRED', 'the media catalog agrees: CLI installed, login required');
    const loginRefusal = await rejection(runOpenArtMembershipGeneration({ manifest, operatorConfirmed:true, dryRun:false }));
    check(loginRefusal.startsWith('OPENART_LOGIN_REQUIRED:') && loginRefusal.includes(`${cli} login`), `generation before login fails closed and names the login command (${loginRefusal})`);
    check(calls(callLog).length === 0, 'the CLI is never invoked before the operator has logged in');

    // (c) Logged in: task-selected model, credit quote, and a dry run that spends nothing.
    mkdirSync(join(home, '.openart'), { recursive: true });
    writeFileSync(join(home, '.openart', 'cli-credentials.json'), '{"stand-in":true}');
    const loggedIn = openArtMembershipStatus();
    check(loggedIn.oauthCredentialPresent === true, 'the OAuth membership credential is detected');
    check(openArtEngine()?.status === 'READY', 'the media catalog reports the membership engine READY');
    const planned = await runOpenArtMembershipGeneration({ manifest, operatorConfirmed:false, dryRun:true }) as Record<string, any>;
    check(planned.executed === false && planned.creditsSpent === false, 'a dry run executes nothing and spends no credits');
    check(planned.model === 'cinema-pro' && /^task-selected-video/.test(planned.modelSelectionReason), `the model is task-selected for a cinematic video, not the cheapest (${planned.model}/${planned.modelSelectionReason})`);
    assert.deepEqual(planned.creditQuote, QUOTE, 'the credit quote comes back from the CLI before anything runs'); checks += 1;
    check(planned.prompt === compileOpenArtDirection(manifest) && planned.directionContract === 'solomon-media-direction-v1', 'the CLI receives the compiled direction manifest');

    // (d) The confirmation gate: asking for a real run WITHOUT operator confirmation still only plans.
    const unconfirmed = await runOpenArtMembershipGeneration({ manifest, operatorConfirmed:false, dryRun:false }) as Record<string, any>;
    check(unconfirmed.executed === false && unconfirmed.creditsSpent === false, 'a real run without operator confirmation degrades to a zero-spend plan');
    const log = calls(callLog);
    const generateCalls = log.filter((line) => line.startsWith('generate '));
    check(log.some((line) => line.startsWith('model list --json')) && log.some((line) => line.startsWith('model cost --model cinema-pro --mode text2video')), 'model discovery and the credit quote were asked of the CLI');
    check(generateCalls.length === 2 && generateCalls.every((line) => line.includes('--dry-run')) && !log.includes('SPEND_ATTEMPT'), `every generate call carried --dry-run; nothing that could spend was run (${generateCalls.length} generate calls)`);
  } finally {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    if (realPath === undefined) delete process.env.PATH; else process.env.PATH = realPath;
    if (realExplicit === undefined) delete process.env.SOLOMON_OPENART_BIN; else process.env.SOLOMON_OPENART_BIN = realExplicit;
  }
}

async function main():Promise<void> {
  const prompt = compileOpenArtDirection(manifest);
  for (const expected of ['Ronin product reveal','slow orbit','same machined part','no text distortion','Prospective Ronin clients','Generic sci-fi clutter']) { assert.match(prompt, new RegExp(expected)); checks += 1; }
  check(MEDIA_ENGINE_POLICY.authority === 'SOLOMON_LOCAL_FIRST', 'cloud engines stay supplemental to local-first authority');

  await hermeticProof();
  console.log(`OPENART_MEMBERSHIP_RUNTIME hermetic proof PASS (${checks} checks) · discovery from ~/.local/bin, login gate, task-selected model, credit quote and confirmation-gated zero-spend plan proven against a stand-in CLI`);

  // Real host: the operator's own HOME and PATH.
  const status = openArtMembershipStatus();
  if (!status.binaryInstalled) {
    console.log('SKIP (UNVERIFIED ON THIS HOST): the official OpenArt CLI is not installed (no SOLOMON_OPENART_BIN, ~/.local/bin/openart or openart on PATH), so the real-CLI membership check did not run. The hermetic proof above passed; this suite is NOT counted as a full PASS.');
    process.exit(2);
  }
  assert.equal(status.apiKeyRequired, false);
  const engine = openArtEngine();
  assert.ok(engine);
  assert.equal(engine!.status, status.oauthCredentialPresent ? 'READY' : 'CLI_INSTALLED_LOGIN_REQUIRED');
  if (status.oauthCredentialPresent) {
    const planned = await runOpenArtMembershipGeneration({ manifest, operatorConfirmed:false, dryRun:true });
    assert.equal(planned.executed, false);
    assert.equal(planned.creditsSpent, false);
    assert.ok(planned.model);
    assert.match(planned.modelSelectionReason, /^task-selected-video/);
    assert.ok(planned.creditQuote);
    console.log('OPENART_MEMBERSHIP_RUNTIME_PASS · official CLI found, OAuth/membership detected, task-selected model and zero-spend quote proven, cloud remains supplemental');
  } else {
    console.log(`OPENART_MEMBERSHIP_RUNTIME_PASS · official CLI found at ${status.binaryPath}; not logged in, so the engine is honestly CLI_INSTALLED_LOGIN_REQUIRED and no plan was requested`);
  }
}

main().catch((error)=>{ console.error(error); process.exitCode=1; });
