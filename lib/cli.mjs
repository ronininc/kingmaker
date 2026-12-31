import { createStudioWebsiteInbox } from './studio-website-inbox.mjs';
import { runStudioBindCommand } from './studio-bind.mjs';
import { startStudioWebsiteRoles } from './studio-website-lifecycle.mjs';
import { directCaptureSource } from './resolver-direct-source.mjs';
import { intakeDemonstration, youtubeDemonstrationLink, videoSourceKind } from './demonstration-intake.mjs';
import { createBackgroundDemonstrations } from './background-demonstrations.mjs';
import { createOpenJevBrowserDock } from './open-jev-browser-dock.mjs';
import { createHash } from 'node:crypto';
import { barEvent, barTurnSignal, createBarTurnQueue } from './bar-events.mjs';
// kingmaker (formerly sol-ghost, still an alias) — an assistant with no window. Your Mac's own apps are the screen, your voice drives it,
// its engine governs every step, the Hands of Horus do the clicking.
//
//   kingmaker start [--no-voice] [--quiet] [--voice-mode auto|voice|text] [--port N]   run it here; this terminal is the owner console
//   kingmaker voice [owner|verified|propose]            what your spoken word can do (default: owner)
//   kingmaker enroll [--forget]                         enroll your voice for the verified mode (typed, here)
//   kingmaker say "<text>"                              one turn from any shell (can only propose)
//   kingmaker job "<text>" [--json] | job status <id>   one bar turn from an automation agent: no window, no clicks (can only propose)
//   kingmaker installer install <owner/repo|link>       the Ronin Installer: a repo's latest release, checked and installed
//   kingmaker wake                                      launch Kingmaker.app, or wake it (what "Hey Siri, wake Kingmaker" does)
//   kingmaker siri                                      add the "Wake Kingmaker" Siri Shortcut (opens Shortcuts to confirm)
//   kingmaker tour                                      show the first-run tour in the bar again
//   kingmaker onboarding [status]                       owner email/password onboarding for the app window
//   kingmaker node status | enroll                       verified account node inventory (interactive, no control)
//   kingmaker background [status|enable|disable]        open-lid, AC-powered, display-off always-on host mode
//   kingmaker provider list | open ID | docs ID | ask ID MODEL   optional human-operated provider access
//   kingmaker helper status | models | check … | assist …   Freebuff Developer API helper (FREEBUFF_API_KEY; advice only)
//   kingmaker intigriti status | programs | show | activity | best   Intigriti reads and lead ranking (INTIGRITI_TOKEN; read-only)
//   kingmaker key <provider>                            an API key from this terminal into the vault (owner)
//   kingmaker mcp                                       MCP control surface over stdio (can only propose)
//   kingmaker iphone [status|see|tap|open|call|text|trust|dnc|do…]   drive your iPhone through iPhone Mirroring
//   kingmaker status                                    is it up, what is waiting, how much RAM
//   kingmaker stop                                      stop a running Kingmaker
//   kingmaker settings                                  open Kingmaker's settings in your browser, only when asked
//   kingmaker chrome                                    set up / refresh Kingmaker's Chrome connector
//   kingmaker doctor                                    check every piece it needs on this Mac
//   kingmaker scan [--find] [--force] [--json]          inventory this Mac: apps, CLIs, MCP servers, keys (names); --find looks online for tools
//   kingmaker tools                                     what Kingmaker can drive and the tools it proposes (install them at the console)
//   kingmaker translate <file> [--to <language>] [--surface <name>] [--out <file>] [--dir <workdir>]   translate source code into another language (conducted method; the delivery carries its provenance record + verification tier)
//   kingmaker storage list | approve <mount> --roles … | status | copy <role> | models | eject-check <label>   approved external drives (lib/external-storage.mjs)
//   kingmaker craft [status]                            the seven ArtCraft apps: installed, version, or the fix
//   kingmaker craft install [app…] [--jobs N]           build them from source, one at a time, paced (all seven if none named)
//   kingmaker craft <app> [what…] [--input F] [--says T] ask Kingmaker to run one (a write is read back; only the owner's word runs it)
//   kingmaker build <what…> | build status             build a tool/tracker/site with the engine (read back; only the owner's word builds it)
//   kingmaker research <question…> | research source [browser-first|api-first|api-only]   governed web research; source is the owner's to set
//   kingmaker merchant clover dry-run|apply [--fixture] [--merchant N] [--item L]   Clover menu write-lane; dry-run proposes, apply is the owner's word
//   kingmaker fabricate <what…>  (alias cad)            plan a part with the engine — planning only, never runs a machine
//   kingmaker twin list | show <id> | back-burner <id> | export <id> | task <id> <taskId> <action>   Project Twins; task is the owner's word
//   kingmaker rd map | audit | doctor | route | run    governed R&D floor; no automatic downloads
//   kingmaker meeting join [--name N] [--crm URL] [--json]   an agent goes into the CRM's meetings and stays; --json lets any agent hear and speak
//   kingmaker markets install | status                 TradingAgents (research only, local models): put it on this Mac, or check it
//   kingmaker markets <TICKER> [--date D] [--model M] [--deep-model M] [--analysts a,b] [--rounds N]   its analyst desk rates one ticker

import { execFile, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentStatus, artcraftDoctor, cloverApply, cloverDryRun, codegenProjects, controlStatus, health, ownerCall, pendingProposals, postHealthSnapshot, projectTwin, projectTwinBackBurner, projectTwinExport, projectTwins, projectTwinTaskAction, researchSource, setResearchSource, streamEvents, turn } from './client.mjs';
import { buildTurnText, classifyBuildAsk, projectLine } from './codegen.mjs';
import { normalizeResearchMode, researchTurnText, RESEARCH_MODES, sourceLine } from './research.mjs';
import { applyOutcome, cloverApplyBody, cloverIntentBody, diffLines } from './merchant.mjs';
import { fabricateTurnText } from './fabrication.mjs';
import { backBurnerLines, normalizeTwinAction, twinLine, twinTaskBody } from './project-twin.mjs';
import { createDuress, liveDuressDeps } from './duress.mjs';
import { createBarGuard, frameBarTurn } from './bar-guard.mjs';
import { followStream } from './announcements.mjs';
import { classifyCraftAsk, cleanCraftWork, CRAFT_APP_IDS, CRAFT_APPS, craftApp, craftBinDir, craftDoctor, craftDoctorLines, craftInboxDir, craftTurnText, craftWorkDir, defaultJobs, installCraftApps, LIGHTCRAFT_LIMITS, engineCraftLine, stageCraftInput } from './artcraft.mjs';
import { openKeyPage, readAnswer, readHidden, readOwnerNonce, runKeyFlow, sealFromKeyField } from './keys.mjs';
import { storeProviderKey, storedLine } from './key-acquire.mjs';
import { buildCatalog, churnScan, createHbClient, ensureHuggingBayMcp, pullModel } from './huggingbay.mjs';
import { createHealthReporter, handsPermissions, peekabooInfo, peekabooPermissions, readFoundation } from './health.mjs';
import { createVoiceTurnLedger, readVoiceTurnTally, voiceTurnsPath } from './voice-ledger.mjs';
import { provisionKnowledge } from './knowledge.mjs';
import { meetingHold, pollMeetingRelease } from './meeting.mjs';
import { askOwner } from './ask-owner.mjs';
import { createPermissionCards } from './permission-cards.mjs';
import { createGatePrompter, ownerKey } from './ask-gate.mjs';
import { openGateFolder } from './gated-runner.mjs';
import { createDeskOfDevice, deviceDoctorLines, summaryLines } from './device-desk.mjs';
import { deviceMapPath, readDeviceMap } from './device-scan.mjs';
import { syncChromeConnector } from './chrome.mjs';
import { serveStdio } from './mcp.mjs';
import { barKeyFile, createJobInbox, findInbox, jobRefusal, sendByLink, submitApprovedWebsiteJob, submitJob, waitJob } from './job-inbox.mjs';
import { createBridge, iphoneDir } from './iphone-bridge.mjs';
import { createChatgptBrain } from './chatgpt-brain.mjs';
import { createGrokBrain } from './grok-brain.mjs';
import { createFreebuffBrain } from './freebuff-brain.mjs';
import { describeBackground, runBackgroundCommand } from './background.mjs';
import { checkCardDirectory, isInternalModel, resolveModelStorage, usesModelCard } from './model-storage.mjs';
import { ensureCardOllama, OLLAMA_DEFAULT_BASE } from './ollama-runtime.mjs';
import { chosenModelEnv, findModel, MODEL_CATALOG, modelLine, modelsFor, readModelChoice, readModelsDir, saveModelChoice, saveModelsDir, scanGguf } from './models.mjs';
import { BRAINS, createClaudeBrain, readBrainChoice, resolveBrain, saveBrainChoice } from './claude-brain.mjs';
import { findGhostBinary, findPeekabooBinary, isolatedRun, pidAlive, resolvePaths } from './paths.mjs';
import { defaultTenant, openLearning } from './learning.mjs';
import {buildMintedReusableSkillPacket} from './reusable-skill-policy.mjs';
import { fleetDraft, installationId, openSharing } from './sharing.mjs';
import { freemem, homedir, totalmem } from 'node:os';
import { dispatchOpenJevSeat, openJevSeatInvocation } from './open-jev-seats.mjs';
import { newInstallationId, sanitizeForFleet, validatePacket as validateFleetPacket } from '../vendor/fleet/fleet-packet.mjs';
import { routeLane, ruleLane, writerModel } from './fast-route.mjs';
import { fetchJson } from './http-json.mjs';
import { beforeModelSelection, cacheCandidatesForTask, leavesLocalWeights, weightHunterEnabled } from './weight-hunter.mjs';
import { isWorkflowCreationRequest } from './workflow-intent.mjs';
import { prepareWorkflowPlanning } from './workflow-planning.mjs';
import { splitInstructionChain } from './turn-chain.mjs';
import { isSelfContainedReasoningPrompt, runDirectReasoning } from './direct-reasoning.mjs';
import { runCodeTranslation } from './code-translate.mjs';
import { DecisionRouter } from './decision-router.mjs';
import { resolveSystemOneRoute, startSystemOneServer } from './systemone-server.mjs';
import { governancePlan } from './governance-mode.mjs';
import { syncMcpConnectors } from './mcp-connector-sync.mjs';
import { chainAuditSink, createReflexLayer, decisionBriefText, decisionVerdictLine, isDecisionRequest, reflexEnabled } from './reflex-layer.mjs';
import { createOllamaSeatClient, createReflexSeatKeeper, reflexSeatLine, reflexSeatPlan } from './reflex-seat.mjs';

/** This machine's measured memory for a reflex seat plan (lib/reflex-seat.mjs): the seat is planned
 * against measured free memory — there is no Mac-class table to read it from anymore. */
const measuredMemory = () => ({ freeGb: freemem() / 2 ** 30, totalGb: totalmem() / 2 ** 30 });
import { createEvictionPolicy } from './eviction-policy.mjs';
import { createReflexProducer } from './reflex-producers.mjs';
import { createChain } from './audit-chain.mjs';
import { installRepo, installRequest, parseRepo } from './ronin-installer.mjs';
import { bugRequest } from './bug-loop.mjs';
import { renderRequest } from './render-loop.mjs';
import { isEditFollowUp, permissionGrantReply, withFollowUp } from './follow-up.mjs';
import { GAPS_SCAN_ROUTE, createIdleGaps } from './idle-gaps.mjs';
import { FUNCTIONS, readCalibration, writeCalibration } from './calibration.mjs';
import { connectorFlowSteps, createFlow, keyFlowSteps } from './flow.mjs';
import { resolveChatAttachments } from './chat-artifacts.mjs';
import { listArtifacts } from './artifacts.mjs';
import { createSkillFolder } from './skill-create.mjs';
import {addFleetSkill,loadFleetSkillCatalog,startFleetSkillRefresh} from './fleet-skills.mjs';
import { isAdRequest, makeAdVideo } from './ad-video.mjs';
import { factsFor } from './kingmaker-facts.mjs';
import { imageLaneSetup, makeImage } from './image-lane.mjs';
import { conductCapacity, generativeCapacityEnabled, missingLine, planCapacity } from './generative-capacity.mjs';
import { createMethodConductor } from './method-conductor.mjs';
import { loadMethodsIndex } from './brain-library.mjs';
import { buildCatalogSources, createBrainLibraryAccess } from './brain-library-access.mjs';
import { libraryRemoteEnabled } from './brain-library-repo.mjs';
import { fieldPhotoTurn, visionReady } from './field-photo.mjs';
import { suggestNext } from './next-suggest.mjs';
import { acknowledgeFinding, addConnector, connectorTurn, connectorView, listConnectors, removeConnector } from './connectors.mjs';
import { extensionView, installExtension, loadCatalog, readAccounts, runtimesFor } from './extensions.mjs';
import { absorbConnector, recordUse, sweepIdle } from './absorb.mjs';
import { BRAIN_ROLES, ABLITERATED_CODERS, ABLITERATED_MODELS, abliteratedModelEnv, DESKTOP_NONCE_HEADER, HANDS_NAMES, hostMemoryGb, LARGE_CODER_MIN_GB, mintLaunchSecrets, selectHands } from './profile.mjs';
import { BACKEND_RESPAWN_DELAYS_MS, clearDaemonState, DEFAULT_PORT, portFree, readDaemonState, startBackend, startBlockers, superviseBackend, writeDaemonState } from './runtime.mjs';
import { startKingmakerKsHost } from './governed-ks-channel.mjs';
import { createPhaseTimer } from './cold-start.mjs';
import { prewarmModel, prewarmReflex, reflexPrewarmModel, runBackgroundStages, startupModelWarmAllowed, startupStagePlan } from './model-warm.mjs';
import { ensureResidentEngine, probeResidentEngine, stopResidentEngine } from './resident-engine.mjs';
import { createOwnerSession, classifyLine, keyArg, resolveVoiceAuthority, VOICE_AUTHORITIES } from './session.mjs';
import { browseTarget, describeBrowse, describeLinks, describeWall, evidenceLinks, evidenceTargets, openDesktopWall } from './evidence.mjs';
import { createConsoleIpc, enrollBlockers, runEnrollment } from './enroll.mjs';
import { embedUtterance, isAttestedOwnerVoice, learnSelfPrint, openOwnerVoice, ownerVoiceForLoop, ownerVoiceLine } from './owner-voice.mjs';
import { createSegmenter, extendVocabulary, openMicrophone, readWakePhrases, setMissingVoiceHandler, speak, startVoiceLoop, synthesizeKokoroWav, transcribeVoiceSamples, resolveVoiceTranscription, wakeSetup } from './voice.mjs';
import { languageName, warmVoices } from './lang.mjs';
import { homeFolder, tidyDesktop } from './kingmaker-home.mjs';
import { createIntegrity, MODIFIED_NOTE } from './integrity.mjs';
import { companionControl, companionWanted, createCompanion, setCompanionWanted } from './phone-companion.mjs';
import { configurePhoneLauncherUpdate } from './phone-launcher-update.mjs';
import { PHONE_ICON } from './phone-icon.mjs';
import { bridgeMetrics } from './bridge-metrics.mjs';
import { meter, meterDataset, meterFail, meterSnapshot, recordTo } from './token-meter.mjs';
import { crmDatasetId, memoryDatasetId, noteKnowledgeRun } from './datasets.mjs';
import { readInstallConfig } from './install-config.mjs';
import { callOwner, forgetPhone, readPhone, savePhone, TWILIO_CONSOLE } from './phone.mjs';
import { readUpdateConfig, runningVersion } from './update.mjs';
import { dispatchAddons, listAddons, loadAddons, makeHost, ronin, roninOnly } from './addons.mjs';
import { ADDON_CORE } from './addon-core.mjs';
import { checkPayload, payloadProblem } from './payload.mjs';
import { makeAddonVerifiers } from './addon-entitlement.mjs';
import { desktopVoiceStartup, findRingApp, startRing, textOnlyFor, voicePlan } from './ring.mjs';
import { startHeadlessHostAssertion, startIdleSleepAssertion, withIdleSleepAssertion } from './power.mjs';
import { createInteractionArbiter } from './interaction-owner.mjs';
import { forecastFromNwsDock, nwsForecastRequest, verifyNwsDraft } from './nws-dock.mjs';
import { requestIntent } from './request-intent.mjs';
import { sourceAcquisitionRequest, acquireFromSource, distillRequest, distillSource } from './source-acquisition.mjs';
import { evidenceRunAnswer } from './evidence-command.mjs';
import { blenderSceneRequest, blenderStillRequest, registerPackagedOpenJevDock } from './open-jev-docks.mjs';
import { createBehaviorChat } from './behavior-chat.mjs';
import { conductParts, reloadInstructions, sopFor, withInstructions } from './instructions.mjs';
import { commandMenu } from './command-list.mjs';
import { localModelTurn } from './local-turn.mjs';
import { answerInSeat, bigModelEnv, seatContext, sizedModels } from './answer-model.mjs';
import { createLocalTaskContexts, isLocalFollowUp, localTaskIntent, reclaimProgramPaths, runFollowUp, runLocalTask } from './local-task.mjs';
import { offerTextExport } from './missing-method-export.mjs';
import { markTour, tourCommand, tourControl, tourMessage } from './first-run.mjs';
import { createOnboardingServer, findOnboardingServer, onboardingBarMessage, onboardingSkip } from './onboarding-server.mjs';
import { onboardingStatus } from './onboarding.mjs';
import { resolveMailTransport } from './onboarding-mailer.mjs';


/** Opened by Siri (the "Wake Kingmaker" shortcut) or `kingmaker wake`: Kingmaker.app registers the kingmaker:// scheme. */
export const WAKE_LINK = 'kingmaker://wake';
/** The pre-rename link: Kingmaker.app still registers it, so a "Wake Ghost" shortcut made before keeps working. */
export const LEGACY_WAKE_LINK = 'solghost://wake';

const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;

function flagValue(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function resolvePort(args, paths) {
  const explicit = Number(flagValue(args, '--port') || process.env.KINGMAKER_PORT || process.env.SOL_GHOST_PORT);
  if (Number.isInteger(explicit) && explicit >= 1024 && explicit <= 65535) return explicit;
  return readDaemonState(paths)?.port ?? DEFAULT_PORT;
}

// Paid add-ons (docs/addons.md §5): free Kingmaker ships this generic hook and ZERO add-on code. An add-on loads only
// when this Mac holds a valid entitlement — loadAddons re-checks the manifest signature, the file hashes, `requires`
// and (for paid) the entitlement + its /cert-status revocation before importing the entry and calling register(host).
// With no add-on installed the registry below stays empty and nothing else in Kingmaker changes.
const addonCommands = new Map();
const registerCliCommand = (name, fn) => { if (name && typeof fn === 'function') addonCommands.set(String(name), fn); };
/**
 * Where installed add-ons live: the Mac's own state, fixed before an add-on's profile can move the state elsewhere (main
 * loads add-ons first, then applies that profile), so `addons install` and every later load agree on one folder.
 */
let addonRoot = null;
const addonsDir = (paths) => addonRoot ?? join(paths.state, 'addons');
/** What `kingmaker start` hands the add-ons once it knows them (they load earlier, in main): its port and its log. */
let addonPort = null;
// Until `start` hands its log over, add-on events (loaded, skipped and why) wait here, then go to that log in order.
const earlyAddonEvents = [];
let addonLog = (event, fields) => { if (earlyAddonEvents.length < 200) earlyAddonEvents.push([event, fields]); };
const useAddonLog = (log) => { addonLog = log; for (const [event, fields] of earlyAddonEvents.splice(0)) log(event, fields); };
function addonDeps(paths) {
  const root = addonsDir(paths);
  // install:{} — the engine does NOT re-check installId/deviceSha256 here. Those bind to the LAUNCHER's values (set
  // when the entitlement is minted, enforced launcher-side at install), which Kingmaker would read from the
  // handed-over install cert (a follow-up once that handoff format is pinned). The signature, sku, expiry and
  // revocation are all enforced; the verifiers fail closed when the pinned keys are absent.
  const verifiers = makeAddonVerifiers({ install: {}, config: readUpdateConfig(paths.state), cacheDir: join(root, '.cache') });
  return { root, requires: { kingmaker: VERSION, arch: process.arch === 'arm64' ? 'arm64' : process.arch }, install: {}, ...verifiers };
}
function addonServices(livePaths, port) {
  // The narrow core capabilities meeting-notes declared it needs (docs/addons.md §1), built from core only so the hook
  // imports no add-on code. The add-on builds its own speaker (its lib/floor-audio-webrtc.mjs) over `synthesize`.
  return {
    transcriber: (samples, opts = {}) => transcribeVoiceSamples(samples, livePaths().voice, { language: process.env.SOL_GHOST_LANG || 'auto', prompt: opts?.prompt || '' }),
    synthesize: (line) => synthesizeKokoroWav(line),   // Kokoro → a WAV file ({ out, dir }), or null
    turn: async (text) => { try { return (await turn(port ?? addonPort ?? resolvePort([], livePaths()), { text }))?.spoken ?? null; } catch { return null; } },
    // The core modules an add-on may ask for by name (lib/addon-core.mjs): the Ronin office add-on binds these.
    lib: ADDON_CORE,
  };
}
async function loadInstalledAddons(paths, { port = null, live = false } = {}) {
  // Loaded early (main, live): the paths are read when a service runs, after the add-on's profile is applied.
  const livePaths = live ? () => resolvePaths() : () => paths;
  const log = (event, fields) => addonLog(event, fields);
  const host = makeHost({ version: VERSION, paths: addonsDir(paths), log, command: registerCliCommand, services: addonServices(livePaths, port) });
  await loadCheckoutAddons(host, { log });
  await loadAddons(host, { ...addonDeps(paths), log });
}
/**
 * An owner's checkout carries add-on sources beside lib/ (addons/<id>/addon.json): those load from source, as the rest of
 * the checkout does. The app and the public repo have no addons/ folder, so there only installed, entitled add-ons load.
 */
async function loadCheckoutAddons(host, { log = () => {} } = {}) {
  const dir = fileURLToPath(new URL('../addons/', import.meta.url));
  if (!existsSync(dir) || process.env.KINGMAKER_ADDONS === 'off') return;
  for (const id of readdirSync(dir)) {
    let desc; try { desc = JSON.parse(readFileSync(join(dir, id, 'addon.json'), 'utf8')); } catch { continue; }
    try {
      const mod = await import(new URL(`../addons/${id}/${desc.entry}`, import.meta.url).href);
      await mod.register?.(Object.freeze({ ...host, paths: join(host.paths, id) }));
      log('addon_loaded', { id, from: 'checkout' });
    } catch (error) { log('addon_skip', { id, why: String(error?.message || error).slice(0, 200) }); }
  }
}
/** Add-ons, once per process: before the engine starts (an add-on can set its environment) and before a command needs one. */
let addonsLoading = null;
const ensureAddons = (paths, opts = {}) => (addonsLoading ??= loadInstalledAddons(paths, opts).catch(() => {}));
/** The piped entitlement envelope for `addons install` — read from STDIN, never argv (docs/addons.md §3). '' if none. */
async function readStdinText() {
  try {
    if (process.stdin.isTTY) return '';
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8').trim();
  } catch { return ''; }
}

// How long the doctor waits for Ollama. 2000 ms gave a false ✗ on an 8 GB Mac under swap: seen up to
// 6100 ms here (3 times), fleet p95 6000 ms on darwin-arm64-8gb. Sized 1.5 × that, 3–30 s.
export const OLLAMA_PROBE_TIMEOUT_MS = 10_000;

async function ollamaUp() {
  try { return (await fetchJson('http://127.0.0.1:11434/api/tags', { timeoutMs: OLLAMA_PROBE_TIMEOUT_MS })).ok; } catch { return false; }
}

/** The models Ollama has installed (names), or [] when it is not answering. */
const cardConfigured = () => Boolean(String(process.env.KINGMAKER_MODEL_CARD ?? '').trim()) && usesModelCard();

async function ollamaModels(base = usesModelCard() ? process.env.OLLAMA_HOST || OLLAMA_DEFAULT_BASE : OLLAMA_DEFAULT_BASE) {
  try {
    const r = await fetchJson(`${base.replace(/\/$/, '')}/api/tags`, { timeoutMs: OLLAMA_PROBE_TIMEOUT_MS });
    return r.ok ? (r.json?.models ?? []).map((m) => m.name).filter(Boolean) : [];
  } catch { return []; }
}

/** The installed models with their sizes, for the answering seat (lib/answer-model.mjs); [] when Ollama is not answering. */
async function ollamaSized(base = process.env.OLLAMA_HOST || OLLAMA_DEFAULT_BASE) {
  try {
    const r = await fetchJson(`${(/^https?:/.test(base) ? base : `http://${base}`).replace(/\/$/, '')}/api/tags`, { timeoutMs: OLLAMA_PROBE_TIMEOUT_MS });
    return r.ok ? sizedModels(r.json?.models) : [];
  } catch { return []; }
}

/**
 * ONE /api/tags round trip answering both launch questions — is Ollama up, and which models are
 * installed — under the bounded probe timeout. Launch used to ask them in two sequential round
 * trips; on a swapping 8 GB Mac each one can cost seconds (see OLLAMA_PROBE_TIMEOUT_MS), so the
 * second trip was pure cold-start latency for information the first already carried.
 */
async function ollamaProbe() {
  try {
    const r = await fetchJson('http://127.0.0.1:11434/api/tags', { timeoutMs: OLLAMA_PROBE_TIMEOUT_MS });
    if (!r.ok) return { up: false, models: [] };
    return { up: true, models: (r.json?.models ?? []).map((m) => m.name).filter(Boolean) };
  } catch { return { up: false, models: [] }; }
}

/**
 * Pure: the glow for this moment. Speaking wins; then something waiting for your word; then a background project
 * (a studio project finding tools and driving apps) shows as "thinking" while the voice is idle, so the screen
 * edge says Kingmaker is working even when you are not talking to it. Otherwise the voice state.
 */
export function glowState(state, { voiceState, waiting, working }) {
  if (state === 'speaking') return 'speaking';
  if (waiting) return 'waiting';
  if (working && (voiceState === 'asleep' || voiceState === 'awake')) return 'thinking';
  return voiceState;
}

/** Pure: one line about the models Kingmaker will run. */
export function modelsLine(pins, env = process.env, totalMemGb = hostMemoryGb()) {
  if (String(env.SOL_GHOST_ABLITERATED ?? '').trim() === '0') return 'Models: the engine\'s stock models (SOL_GHOST_ABLITERATED=0).';
  const missing = [...new Set(Object.values(ABLITERATED_MODELS))].filter((m) => !Object.values(pins).includes(m));
  const coder = pins.SOLOMON_LOCAL_CODING_MODEL;
  const bigMac = totalMemGb >= LARGE_CODER_MIN_GB;
  const coderPart = !coder ? ` Coder: stock (ollama pull ${ABLITERATED_CODERS.small}).`
    : coder === ABLITERATED_CODERS.large ? ' Coder: the abliterated 7b (this Mac has the memory for it).'
    : ` Coder: the abliterated 1.5b${bigMac ? ` (this Mac can run the 7b: ollama pull ${ABLITERATED_CODERS.large})` : ', sized to this Mac'}.`;
  if (!missing.length) return `Models: abliterated (refusals removed): huihui_ai/qwen3-abliterated 1.7b for chat, decisions, planning and drafts, 0.6b for intent and reflexes; huihui_ai/qwen3.5-abliterated 2b for builds and vision.${coderPart}`;
  return `Models: ${Object.keys(pins).length ? 'partly abliterated' : 'stock'}; not installed: ${missing.join(', ')} (ollama pull ${missing[0]}).${coderPart}`;
}

/**
 * Pure: one line about the wake word. Cemented: the word, how it is also heard, and that only a reinstall changes it.
 * Legacy (no install.json yet): the default word, plus the old Ghost names it still answers to.
 */
export function wakeWordLine(install, setup) {
  if (install?.cemented) {
    const heard = setup.names.filter((n) => n !== setup.word.toLowerCase());
    return `Wake word: "${setup.word}" (cemented at install${heard.length ? `; also heard as "${heard.join('", "')}"` : ''}). To change it, delete Kingmaker and install it again.${setup.ignored.length ? ` (${setup.ignored.join(', ')} is ignored: the word is cemented.)` : ''}`;
  }
  const why = install?.reason === 'invalid' ? ` install.json could not be read (${install.detail}), so this runs as a legacy install.` : '';
  return `Wake word: "${setup.word}" (the default; no word was cemented at install, so "ghost" and "Sol Ghost" still wake it too).${why}`;
}

/** `kingmaker models` (what fits this Mac), `models all`, `models abliterated|stock`, `models use <id>`, `models pull <id>`. */
/** The Hugging Bay catalog this checkout ships (lib/huggingbay-catalog.json), [] when there is none yet. */
function hbCatalog() {
  try { return JSON.parse(readFileSync(new URL('./huggingbay-catalog.json', import.meta.url), 'utf8')).entries ?? []; } catch { return []; }
}

/** kingmaker models hb search <words> | info <id> | pull <id> | catalog [--ram <GB>] */
async function cmdHuggingBay(paths, args) {
  const [verb, ...rest] = args;
  const words = rest.filter((a, i) => !a.startsWith('--') && !String(rest[i - 1] ?? '').startsWith('--')).join(' ').trim();
  const client = createHbClient();
  if (verb === 'search') {
    const { rows, total } = await client.search(words || 'abliterated', { limit: 100 });
    const hits = rows.filter((r) => /gguf/i.test(`${r.name} ${r.id}`) && Number(r.hostedFileCount) > 0);
    console.log(`Hugging Bay: ${total} records for "${words || 'abliterated'}"; hosted GGUF on this page: ${hits.length}.`);
    for (const r of hits.slice(0, 40)) console.log(`  ${r.id}  (${r.license || 'licence unknown'})`);
    console.log('kingmaker models hb info <id> shows the file, its SHA-256 and the RAM it needs; pull downloads it.');
    return 0;
  }
  if (verb === 'info') {
    const m = await client.model(words);
    if (!m?.id) { console.error(`✗ Hugging Bay has no record "${words}".`); return 1; }
    console.log(`${m.name}
  licence ${m.licenseLabel || 'unknown'} (commercial use: ${m.commercialUse || 'unknown'}) · ${m.status || ''}`);
    if (m.mainFile) console.log(`  ${m.mainFile.path}  ${(Number(m.mainFile.sizeBytes) / 1e9).toFixed(2)} GB  needs ~${m.ramNeededGb ?? '?'} GB RAM
  sha256 ${m.mainFile.sha256}`);
    return 0;
  }
  if (verb === 'pull') {
    if (!words) { console.error('kingmaker models hb pull <hugging bay id>'); return 1; }
    const storage = isInternalModel(words.replace(/^hf-model-/, '')) ? null : resolveModelStorage(paths.state);
    let dir = storage?.cardRoot
      ? checkCardDirectory(storage, join(storage.cardRoot, 'models', 'gguf'), { create: true })
      : readModelsDir(paths);
    if (!dir) { dir = join(paths.state, 'models', 'gguf'); mkdirSync(dir, { recursive: true }); saveModelsDir(paths, dir); console.log(`Models folder: ${dir} (change it: kingmaker models dir <folder>)`); }
    const capAt = rest.indexOf('--max-gb'), maxBytes = capAt >= 0 ? Number(rest[capAt + 1]) * 1e9 : Infinity;
    const r = await pullModel({ client, id: words, modelsDir: dir, maxBytes, onProgress: (got, all) => process.stdout.write(`\r  ${(got / 1e9).toFixed(2)} / ${(all / 1e9).toFixed(2)} GB`) });
    process.stdout.write('\n');
    if (!r.ok) { console.error(`✗ ${r.why}`); return 1; }
    console.log(`${r.already ? '✓ Already here' : '✓ Downloaded and verified (SHA-256 matches)'}: ${r.path}`);
    const own = scanGguf(dir).find((d) => d.file === r.path);
    if (own) console.log(`Use it: kingmaker models use ${own.id}  (a verified download is not proof it runs; try it once)`);
    return 0;
  }
  if (verb === 'catalog') {
    const i = rest.indexOf('--ram'), ram = i >= 0 ? Number(rest[i + 1]) : Math.round(hostMemoryGb());
    console.log(`Building the abliterated catalog from Hugging Bay (models that need ≤ ${ram} GB)… this takes a few minutes.`);
    const r = await buildCatalog({ client, maxRamGb: ram, log: (event, d) => { if (event === 'hb_catalog_page' && d.page % 10 === 0) console.log(`  ${d.q}: page ${d.page + 1}, ${d.candidates} hosted GGUF so far`); } });
    const out = new URL('./huggingbay-catalog.json', import.meta.url);
    writeFileSync(out, `${JSON.stringify({ source: 'https://huggingbay.xyz', builtAt: new Date().toISOString(), maxRamGb: ram, scanned: r.scanned, candidates: r.candidates, entries: r.entries }, null, 2)}\n`);
    console.log(`✓ ${r.entries.length} abliterated GGUF models (of ${r.candidates} hosted GGUF looked up, ${r.scanned} records scanned) → ${out.pathname}`);
    return 0;
  }
  if (verb === 'churn') {
    // The monthly scan (LaunchAgent org.kingmaker.hb-churn, 1st of the month): reports into catalog/churn/, downloads nothing.
    const dir = new URL('../catalog/churn/', import.meta.url), statePath = new URL('state.json', dir);
    mkdirSync(dir, { recursive: true });
    let state = null; try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* the first scan is a baseline */ }
    // --monthly (the daily LaunchAgent): scan only when the last good scan is 28+ days old, so a day Hugging Bay is down is
    // simply tried again the next morning.
    if (rest.includes('--monthly') && state?.scannedAt && Date.now() - Date.parse(state.scannedAt) < 28 * 86_400_000) {
      console.log(`Hugging Bay churn scan: last scan ${state.scannedAt.slice(0, 10)}; the next is due ${new Date(Date.parse(state.scannedAt) + 28 * 86_400_000).toISOString().slice(0, 10)}.`);
      return 0;
    }
    let picksFile = { picks: [], maxGbPerFile: 16 }; try { picksFile = JSON.parse(readFileSync(new URL('../catalog/kingmaker-picks.json', import.meta.url), 'utf8')); } catch { /* no picks yet */ }
    let r;
    try { r = await churnScan({ client, state, picks: picksFile.picks ?? [], maxGbPerFile: picksFile.maxGbPerFile ?? 16, maxRamGb: Math.round(hostMemoryGb()) }); }
    catch (error) {
      // Nothing is saved from a partial scan: missing pages would read as models "removed".
      const why = String(error?.message ?? error).slice(0, 120);
      console.error(`✗ Hugging Bay churn scan didn't finish (${why}); nothing was saved. It runs again tomorrow.`);
      if (rest.includes('--notify')) { try { execFileSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(`Hugging Bay was unavailable (${why}). Trying again tomorrow.`)} with title "Kingmaker: churn scan"`], { stdio: 'ignore' }); } catch { /* no notification */ } }
      return 1;
    }
    writeFileSync(statePath, `${JSON.stringify(r.state)}\n`);
    const reportPath = new URL(`${r.day}.md`, dir);
    writeFileSync(reportPath, r.report);
    const summary = state ? `${r.added} added, ${r.removed} removed, ${r.worth} worth a look${r.pickChanges.length ? `, ${r.pickChanges.length} pick change(s)` : ''}` : `baseline of ${Object.keys(r.state.entries).length} builds`;
    console.log(`✓ Hugging Bay churn scan: ${summary}. Report: ${reportPath.pathname}`);
    if (rest.includes('--commit')) {
      const repo = new URL('..', import.meta.url).pathname;
      try { execFileSync('git', ['-C', repo, 'add', 'catalog/churn'], { stdio: 'ignore' }); execFileSync('git', ['-C', repo, 'commit', '-m', `Hugging Bay churn scan ${r.day}: ${summary}`, '--', 'catalog/churn'], { stdio: 'ignore' }); console.log('✓ Committed to the repo.'); }
      catch (e) { console.log(`! Not committed (${String(e?.message ?? e).slice(0, 80)}); the report is saved.`); }
    }
    if (rest.includes('--notify')) { try { execFileSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(summary)} with title "Kingmaker: Hugging Bay churn scan"`], { stdio: 'ignore' }); } catch { /* no notification */ } }
    // --refresh (the owner, 2026-10-15: the library rotates itself on the 30-day churn): the new builds worth a look are
    // pulled, measured here and the Brain Library rebuilt and pushed (lib/bench-cli.mjs libraryRefresh). Picks change
    // only by a reviewed commit; the proposal is written beside the report.
    if (rest.includes('--refresh')) return (await import('./bench-cli.mjs')).cmdLibrary(paths, ['refresh', '--publish']);
    return 0;
  }
  console.log('kingmaker models hb search <words> | info <id> | pull <id> [--max-gb N] | catalog [--ram <GB>] | churn [--commit] [--notify]');
  return verb ? 1 : 0;
}

/**
 * `kingmaker translate <file> [--to <language>] [--surface <name>] [--out <file>] [--dir <workdir>]`
 * — the universal code translator's headless surface (lib/code-translate.mjs; design
 * 2026-11-14). One conducted translation on the smallest sufficient coder model: the
 * pick, the target rule, the provenance record and the verification tier all come from
 * the caller; this function only supplies the local generation seam (Ollama, the same
 * /api/generate bench-cli uses, temperature 0 — one pass) and prints the outcome.
 * Exit 0 = delivered (tier on the line); 1 = a refusal outcome or a failed conduction,
 * with its receipt printed; 2 = usage.
 */
async function cmdTranslate(args) {
  const USAGE = 'usage: kingmaker translate <sourceFile> [--to <language>] [--surface <name>] [--out <file>] [--dir <workdir>]';
  let sourcePath = null; let to = null; let surface = null; let out = null; let dir = null;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--to') to = args[++i] ?? null;
    else if (a === '--surface') surface = args[++i] ?? null;
    else if (a === '--out') out = args[++i] ?? null;
    else if (a === '--dir') dir = args[++i] ?? null;
    else if (a.startsWith('--') || sourcePath) { console.error(USAGE); return 2; }
    else sourcePath = a;
  }
  if (!sourcePath || (to === null && surface === null)) { console.error(USAGE); return 2; }
  let sourceText;
  try { sourceText = readFileSync(sourcePath, 'utf8'); } catch (e) { console.error(`translate: cannot read ${sourcePath}: ${e.message}`); return 1; }
  const paths = resolvePaths();
  const workDir = dir ?? join(paths.state, 'translations', new Date().toISOString().replace(/[:.]/g, '-'));
  const base = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
  const complete = async (model, prompt) => {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0 } }),
    });
    if (!res.ok) throw new Error(`ollama generate failed: HTTP ${res.status}`);
    return String((await res.json()).response ?? '');
  };
  const r = await runCodeTranslation({
    sourceText, sourceFile: basename(sourcePath), explicitTarget: to, surface,
    targetFile: out ?? undefined, workDir, complete,
  });
  if (r.status === 'completed') {
    console.log(`translated: ${join(r.workDir, r.targetFile)}`);
    console.log(`record:     ${join(r.workDir, r.recordFile)}`);
    console.log(`model:      ${r.model}${r.evidenced ? ' (evidenced)' : ' (sufficient-unevidenced)'} · delivery: ${r.delivery?.strategy ?? 'n/a'}`);
    console.log(`target:     ${r.targetLanguage} (chosen by ${r.targetChosenBy}) · verification: ${r.verification.tier}`);
    return 0;
  }
  console.error(`translate: ${r.status}${r.haltedAt ? ` at ${r.haltedAt}` : ''} — ${r.reason ?? r.escalation?.reason ?? 'no receipt'}`);
  return 1;
}

async function cmdModels(args) {
  const paths = resolvePaths();
  const [verb, arg] = args;
  if (verb === 'card-ollama') {
    try {
      const card = await ensureCardOllama({ paths });
      console.log(card?.baseUrl ?? OLLAMA_DEFAULT_BASE);
      return 0;
    } catch (error) { console.error(error.message); return 1; }
  }
  if (verb === 'hb' || verb === 'huggingbay') {
    try { return await cmdHuggingBay(paths, args.slice(1)); }
    catch (error) { console.error(`✗ ${error.message}`); return 1; }
  }
  // Model hosts: other machines' Ollama, what is loaded where, exact copies between them, and an honest speed test
  // (lib/model-hosts-cli.mjs). The pinned reflex seat is named so `stop all` and `warm` never unload it by accident.
  if (['hosts', 'ps', 'warm', 'stop', 'sync', 'speed'].includes(verb)) {
    const m = await import('./model-hosts-cli.mjs');
    const seat = reflexSeatPlan({ measured: measuredMemory(), env: process.env });
    const ask = process.stdin.isTTY ? async (question) => (await askOwner({ body: question.replace(/\s*\[y\/N\]\s*$/i, '') })).ok : null;
    let env = process.env;
    if (cardConfigured()) {
      try {
        const card = await ensureCardOllama({ paths });
        env = { ...env, OLLAMA_HOST: card.baseUrl, OLLAMA_MODELS: card.modelsDir };
      } catch (error) { console.error(`✗ ${error.message}`); return 1; }
    }
    return m.cmdModelHosts(paths, verb, args.slice(1), { env, pinned: seat.active && seat.model ? [seat.model] : [], ask });
  }
  // The starter floor, device facts and the benchmark that measures candidates (lib/mac-profiles.mjs, lib/model-bench.mjs). Profiles and packs are retired.
  if (['profile', 'bench', 'packs', 'setup', 'library'].includes(verb)) { const b = await import('./bench-cli.mjs'); return { profile: b.cmdProfile, bench: b.cmdBench, packs: b.cmdPacks, setup: b.cmdSetup, library: b.cmdLibrary }[verb](paths, args.slice(1)); }
  let card = null;
  let cardStorage = null;
  if (cardConfigured() && verb !== 'dir' && !isInternalModel(arg)) {
    try {
      cardStorage = resolveModelStorage(paths.state);
      card = await ensureCardOllama({ paths, storage: cardStorage });
    } catch (error) { console.error(`✗ ${error.message}`); return 1; }
  }
  const installed = new Set(card ? card.models : await ollamaModels());
  const ollamaBin = card?.bin ?? 'ollama';
  const ollamaEnv = card ? { ...process.env, OLLAMA_HOST: card.baseUrl } : process.env;
  if (verb === 'dir') {
    if (!arg) { console.log(readModelsDir(paths) || 'No models folder yet. kingmaker models dir /Volumes/<SSD>/models'); return 0; }
    if (!existsSync(arg)) { console.error(`✗ ${arg} is not there (is the drive plugged in?).`); return 1; }
    saveModelsDir(paths, arg);
    console.log(`Models folder: ${arg} (${scanGguf(arg).length} .gguf files). kingmaker models lists them.`);
    return 0;
  }
  const driveDir = cardStorage ? join(cardStorage.cardRoot, 'models', 'gguf') : readModelsDir(paths);
  const drive = scanGguf(driveDir);
  if (verb === 'use' || verb === 'pull') {
    const own = drive.find((d) => d.id === arg || d.tag === arg);
    if (own) {
      if (!installed.has(own.tag)) {
        const modelfile = join(paths.state, 'Modelfile.import');
        writeFileSync(modelfile, `FROM ${JSON.stringify(own.file)}\n`);
        console.log(`ollama create ${own.tag} from ${own.file}`);
        const ok = await new Promise((resolve) => { const c = spawn(ollamaBin, ['create', own.tag, '-f', modelfile], { stdio: 'inherit', env: ollamaEnv }); c.on('close', (code) => resolve(code === 0)); c.on('error', () => resolve(false)); });
        if (!ok) { console.error(`✗ Ollama could not load ${own.file}.`); return 1; }
      }
      if (verb === 'use') { saveModelChoice(paths, own.tag); console.log(`Local brain: ${own.tag}. Restart Kingmaker (kingmaker stop, then start).`); }
      return 0;
    }
    const x = findModel(arg ?? '');
    if (!x) { console.error(`Unknown model "${arg ?? ''}". See kingmaker models all.`); return 1; }
    if (x.minGb > Math.round(hostMemoryGb())) console.log(`! ${x.id} wants a ${x.minGb} GB Mac; this one has ${Math.round(hostMemoryGb())} GB. It may swap.`);
    if (verb === 'pull' || !installed.has(x.tag)) {
      console.log(`ollama pull ${x.tag}`);
      const ok = await new Promise((resolve) => { const c = spawn(ollamaBin, ['pull', x.tag], { stdio: 'inherit', env: ollamaEnv }); c.on('close', (code) => resolve(code === 0)); c.on('error', () => resolve(false)); });
      if (!ok) { console.error(`✗ Could not pull ${x.tag} (is Ollama running, and is the tag still on the registry?).`); return 1; }
    }
    if (verb === 'use') { saveModelChoice(paths, x.tag); console.log(`Local brain: ${x.id}. Restart Kingmaker (kingmaker stop, then start); kingmaker brain local makes the local lane the one that answers.`); }
    return 0;
  }
  const filter = verb === 'abliterated' ? { abliterated: true } : verb === 'stock' ? { abliterated: false } : {};
  const list = verb === 'all' ? MODEL_CATALOG : modelsFor(hostMemoryGb(), filter);
  console.log(`Models for this Mac (${Math.round(hostMemoryGb())} GB). ▶ chosen  ✓ installed. kingmaker models use <id> pulls and picks one.`);
  for (const x of list) console.log(`  ${modelLine(x, installed, readModelChoice(paths))}`);
  const own = drive.filter((x) => verb === 'all' || ((filter.abliterated === undefined || x.abliterated === filter.abliterated) && x.minGb <= Math.max(8, Math.round(hostMemoryGb()))));
  if (own.length) { console.log(`On your drive (${driveDir}):`); for (const x of own) console.log(`  ${modelLine(x, installed, readModelChoice(paths))}`); }
  else if (!readModelsDir(paths)) console.log('Your own downloads (huggingbay.xyz, Hugging Face): kingmaker models dir /Volumes/<SSD>/models');
  console.log('Other machines and what is loaded: kingmaker models hosts | ps | warm <model> | stop <model|all> | sync <model> --to <host> | speed <model>');
  const hb = hbCatalog().filter((e) => verb === 'all' || !e.ramGb || e.ramGb <= Math.round(hostMemoryGb()));
  if (hb.length) {
    console.log(`From Hugging Bay, abliterated, verified on download (${hb.length}): kingmaker models hb pull <id>`);
    for (const e of hb.slice(0, verb === 'all' ? hb.length : 25)) console.log(`  ${e.id}  ${(e.sizeBytes / 1e9).toFixed(1)} GB, ~${e.ramGb ?? '?'} GB RAM, ${e.license}`);
  }
  return 0;
}

/**
 * The handle an ADOPTED resident presents to the rest of cmdStart (lib/resident-engine.mjs):
 * the same shape as startBackend's return, for an engine this launch did not spawn — it outlived
 * its previous launcher (which died without stopping it) and still answers. Adoption transfers
 * ownership: ready is already true; exited settles when the engine pid dies (polled — there is
 * no child handle to watch); stop() mirrors startBackend's stop (SIGTERM, 20 s, SIGKILL) against
 * the recorded engine pid, so this launch's shutdown, the crash supervisor and the fail-closed
 * paths behave exactly as they do for a spawned engine. backendEnv is empty: the original
 * launch's environment died with it, so env-pinned choices (the voice-turns path, the hands pin)
 * fall back to their defaults for an adopted session.
 */
function attachToResident({ paths, found }) {
  const pid = found.backendPid;
  const exited = new Promise((resolve) => {
    const timer = setInterval(() => { if (!pidAlive(pid)) { clearInterval(timer); resolve({ code: null, signal: null }); } }, 1_000);
    timer.unref?.();
  });
  const stop = async () => {
    if (!pidAlive(pid)) return { code: null, signal: null };
    try { process.kill(pid, 'SIGTERM'); } catch { return { code: null, signal: null }; }
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && pidAlive(pid)) await new Promise((r) => setTimeout(r, 100));
    if (pidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    return { code: null, signal: null };
  };
  return {
    child: { pid },
    ready: Promise.resolve(),
    exited,
    stop,
    logPath: join(paths.logs, 'server.log'),
    crashLog: null,
    ghostBin: findGhostBinary(),
    peekabooBin: findPeekabooBinary(),
    backendEnv: {},
    reused: true,
  };
}

async function cmdStart(args, resolverLauncher, closeResolverSession) {
  // Cold-start phases (lib/cold-start.mjs): the timer starts here — the 'process' phase (node +
  // this module graph) is already spent by the time main() runs, and the bench measures it
  // separately; cmdStart owns preflight → engine → post-ready and logs its rows when ready.
  const cold = createPhaseTimer();
  const paths = resolvePaths();
  let storage;
  try { storage = resolveModelStorage(paths.state, cardConfigured() ? {} : { totalMemBytes: Infinity }); }
  catch (error) { console.error(`✗ ${error.message}`); return 78; }
  const install = readInstallConfig(paths.state);
  const port = Number(flagValue(args, '--port') || process.env.KINGMAKER_PORT || process.env.SOL_GHOST_PORT) || DEFAULT_PORT;
  // Resident engine (lib/resident-engine.mjs): an engine that OUTLIVED its launcher (orphaned —
  // still answering, its pid named by the daemon state) is adopted by this launch instead of
  // refused on the port and lock it holds, so its cold start is never paid twice. A live session
  // ('ready') is NOT adopted — two sessions on one engine is what the blockers exist to prevent —
  // and every blocker the orphan does not explain still refuses, exactly as before.
  const residentProbe = await probeResidentEngine({ paths, port });
  const adoptable = residentProbe.state === 'orphaned' ? residentProbe : null;
  const foundBlockers = await startBlockers(paths, port);
  const blockers = adoptable
    ? foundBlockers.filter((b) => !b.startsWith('Another headless engine (') && !b.startsWith(`Port ${port} is already in use`))
    : foundBlockers;
  if (blockers.length) { for (const b of blockers) console.error(`✗ ${b}`); return 78; }
  // One Ollama probe answers both launch questions (up? which models?) — its model list feeds
  // installedModels below, replacing the second sequential /api/tags round trip.
  const reflexOllamaBase = process.env.OLLAMA_HOST || OLLAMA_DEFAULT_BASE;
  let ollama;
  if (storage.cardRoot) {
    try { ollama = await ensureCardOllama({ paths, storage }); }
    catch (error) { console.error(`✗ ${error.message}`); return 78; }
    process.env.OLLAMA_HOST = ollama.baseUrl;
    process.env.OLLAMA_MODELS = ollama.modelsDir;
  } else ollama = await ollamaProbe();
  if (!ollama.up) console.error('! Ollama is not running, so local answers will degrade. Start it with: brew services start ollama');
  if (!findPeekabooBinary() && !findGhostBinary()) console.error('! No hands are installed, so Kingmaker cannot drive apps. Install Hands of Horus: brew install openclaw/tap/peekaboo (then allow it under Accessibility and Screen Recording).');

  const secrets = mintLaunchSecrets();
  // The voice log keeps decisions (woke, slept, ignored N chars, barge-in, the command sent) so a lost
  // command can be traced. What is heard while asleep is never written, only its length.
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const voiceLog = createWriteStream(join(paths.logs, 'voice.log'), { flags: 'a', mode: 0o600 });
  const log = (event, detail = {}) => {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...detail });
    if (/^(wake|sleep|off|ears|heard|ignored|asleep_ignored|barge_in|mic_exit|mic_reopen|mic_stderr|evidence_opened|evidence_chrome_failed|owner_decision|self_print|utterance_failed|key_request|key_request_dropped|key_field|control_events_dropped|mic_silent|ptt|memory_retire|hb_mcp|evidence_planning|capability_acquisition_gap|request_intent)$/.test(event)) voiceLog.write(`${line}\n`);
    if (process.env.SOL_GHOST_DEBUG === '1') console.error(`[kingmaker] ${line}`);
  };
  const interaction = createInteractionArbiter({ paths, log });
  const headlessHostMode = process.env.KINGMAKER_HEADLESS_HOST_MODE === '1';
  const hostPower = headlessHostMode ? startHeadlessHostAssertion({ log }) : null;
  const installedModels = ollama.models;
  // The local lane: the model the owner chose from the catalog (kingmaker models use <id>) answers as Kingmaker's brain.
  const chosenPins = chosenModelEnv(readModelChoice(paths), installedModels, process.env, BRAIN_ROLES);
  Object.assign(process.env, chosenPins);
  if (Object.keys(chosenPins).length) console.log(`  local model: ${readModelChoice(paths)}`);
  // Otherwise the biggest installed model that fits plans, answers and codes (lib/answer-model.mjs).
  else if (!cardConfigured()) {
    const big = bigModelEnv(await ollamaSized(), { memGb: hostMemoryGb() });
    Object.assign(process.env, big); Object.assign(chosenPins, big);
    if (big.SOLOMON_OLLAMA_MODEL) console.log(`  biggest model that fits: ${big.SOLOMON_OLLAMA_MODEL}${big.SOLOMON_BUILD_MODEL && big.SOLOMON_BUILD_MODEL !== big.SOLOMON_OLLAMA_MODEL ? `, code: ${big.SOLOMON_BUILD_MODEL}` : ''}`);
  }
  console.log(modelsLine(abliteratedModelEnv(installedModels)));
  // Paid add-ons first: load any this Mac is entitled to (none in a free install). register(host) only binds and registers;
  // it never starts anything on its own. Loaded before the engine so an add-on's say in its environment counts.
  addonPort = port; useAddonLog(log);
  await ensureAddons(paths, { port });
  cold.mark('preflight');
  // Start the engine once, or adopt the orphaned resident (ensure re-probes: the gate above ran
  // on a probe moments old, and the acquisition verdict is the one that counts).
  const ensured = await ensureResidentEngine({
    paths, port, log,
    start: async () => ({ backend: await startBackend({ paths, port, secrets, log, installedModels }) }),
  });
  if (ensured.refused) { console.error(`✗ ${ensured.reason}`); return 78; }
  if (ensured.reused && !ensured.adopted) { console.error('✗ A Kingmaker session is already running on this engine. Stop it first (kingmaker stop).'); return 78; }
  const backend = ensured.reused ? attachToResident({ paths, found: ensured.resident }) : ensured.backend;
  writeDaemonState(paths, { pid: process.pid, backendPid: backend.child.pid, port, startedAt: new Date().toISOString(), version: VERSION });
  if (backend.reused) console.log(`Kingmaker ${VERSION} — reusing the engine already running on 127.0.0.1:${port} (engine pid ${backend.child.pid}; it outlived its previous launch) with no window (log: ${backend.logPath})`);
  else console.log(`Kingmaker ${VERSION} — starting its engine (${paths.runtimeSource === 'fork' ? 'from the engine\'s source' : paths.runtimeSource === 'bundle' ? `the runtime inside ${paths.app}` : `borrowed from ${paths.app}`}) with no window on 127.0.0.1:${port} (log: ${backend.logPath})`);

  const controller = new AbortController();
  let pairIfNeeded = async () => {};
  let voice = null;
  let owner = null;
  let ring = null;
  let supervisor = null;
  let backgroundPower = null;
  let shuttingDown = false;
  let companionStop = async () => {};
  let jobInboxStop = async () => {};
  let ksChannelStop = async () => {};
  let onboardingStop = async () => {};
  const shutdown = async (why, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    controller.abort();
    await companionStop().catch(() => {});
    await jobInboxStop().catch(() => {});
    await ksChannelStop().catch(() => {});
    await onboardingStop().catch(() => {});
    voice?.stop?.();
    ring?.stop?.();
    backgroundPower?.release();
    backgroundPower = null;
    hostPower?.release();
    try { owner?.dispose(); } catch { /* the sidecar dies with us anyway */ }
    console.log(`\nStopping (${why})…`);
    // Seeker undocks from the CRM before the core goes (the core's own exit cannot wait for a network call).
    if (ronin) await ownerCall(port, `${ronin.APPROVER_ROUTE}/seats/stop`, { nonce: secrets.nonce, method: 'POST', body: {}, timeoutMs: 6_000 }).catch(() => null);
    // The intentional stop: the supervisor never respawns after it.
    await (supervisor ?? backend).stop();
    clearDaemonState(paths);
    await closeResolverSession?.();
    process.exit(code);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try { await backend.ready; } catch (error) {
    console.error(`✗ ${error.message}`);
    await backend.stop(); clearDaemonState(paths); return 1;
  }
  cold.mark('engine');
  // Governed K↔S channel (KINGMAKER role). Off unless the channel flag and join token are set.
  // A dedicated SOLOMON_KS_PORT / KINGMAKER_KS_PORT listens here; otherwise the engine process
  // attaches /ks/* to its own server (see lib/ks-channel-preload.mjs).
  try {
    const gov = governancePlan({ env: process.env, enginePort: port });
    log('governance_mode', { mode: gov.mode, solomonGates: gov.solomonGates, enginePort: gov.ports.engine, companionPort: gov.ports.companion });
    const ksHost = gov.callSolomon ? await startKingmakerKsHost({
      env: process.env, enginePort: port, state: paths.state, attach: false,
      onLog: (m) => log('ks_channel', { message: m }),
    }) : null;
    if (ksHost) {
      ksChannelStop = () => ksHost.close();
      log('ks_channel', { mode: 'dedicated', port: ksHost.port, role: ksHost.role });
    }
  } catch (error) {
    console.error(`! K↔S channel: ${String(error?.message || error).slice(0, 160)}`);
  }
  // Owner onboarding (email code → password → welcome mail) for the app window. Loopback only.
  const onboarding = createOnboardingServer({ state: paths.state, env: process.env, log });
  try {
    const onboardingPort = await onboarding.start();
    onboardingStop = () => onboarding.stop();
    log('onboarding', { port: onboardingPort, transport: onboarding.mailer.status().mode });
    if (!args.includes('--agent')) {
      const st = onboardingStatus(paths.state, { skip: onboardingSkip(process.env) });
      if (st.needed) console.log(`Set up Kingmaker in the app window, or open http://127.0.0.1:${onboardingPort}/onboarding`);
    }
  } catch (error) {
    console.error(`! Onboarding: ${String(error?.message || error).slice(0, 160)}`);
  }
  // THE IPHONE COMPANION (lib/phone-companion.mjs) runs inside this process: the bar passes kingmaker://companion?op=…
  // on as `companion start|stop|status` (never showing the bar), the Ronin launcher reads it on its loopback /admin
  // routes, and on/off is remembered in the data folder so it comes back with the engine.
  let phoneTurn = null;   // set once the bar's control lines are read (below); without the app a phone's turn is refused
  const work = { running: 0, queued: 0 };   // the engine's turn queue, for the launcher's machine card
  recordTo(paths.state);                    // every model call from here on, for the launcher's history (lib/token-meter.mjs)
  const companion = createCompanion({ ...configurePhoneLauncherUpdate(paths.state), state: paths.state, icon: process.env.KINGMAKER_PHONE_ICON || PHONE_ICON, log: (event, detail) => log(`companion_${event}`, detail),
    onTurn: async (text, meta) => { if (!phoneTurn) throw new Error('Kingmaker runs without its bar'); phoneTurn(text, meta); },
    metrics: () => bridgeMetrics({ state: paths.state, jobs: () => ({ ...work }), tokens: meterSnapshot }) });
  companionStop = () => companion.stop();
  const companionOp = async (op) => {
    let error = null;
    if (op === 'start') { setCompanionWanted(paths.state, true); await companion.start().catch((e) => { error = e.code === 'EADDRINUSE' ? `port ${e.port} is taken` : String(e?.message || e).slice(0, 160); }); }
    else if (op === 'stop') { setCompanionWanted(paths.state, false); await companion.stop(); }
    return { ...companion.status(), ...(error ? { error } : {}) };
  };

  // THE DURESS ("dead man's") SWITCH (lib/duress.mjs): armed OFF. When the owner gives their exact duress password
  // (typed in the bar, sent from the phone, or spoken — all route through routeTurn), it exports a last CSV to a cloud
  // folder, then wipes Kingmaker's whole presence on this Mac. The live wipers refuse to run from a source checkout.
  const duressCloud = async ({ csv, cloud }) => {
    const dirs = cloud ? [cloud] : ['Library/Mobile Documents/com~apple~CloudDocs', 'Library/CloudStorage', 'Dropbox', 'Google Drive'].map((d) => join(homedir(), d));
    for (const d of dirs) { try { if (existsSync(d)) { const f = join(d, `kingmaker-duress-${Date.now()}.csv`); writeFileSync(f, csv, { mode: 0o600 }); return { ok: true, where: f }; } } catch { /* try the next */ } }
    return { ok: false, reason: 'no cloud folder found' };
  };
  const duress = createDuress({ state: paths.state, log, ...liveDuressDeps({ log, cloudSend: duressCloud }) });
  if (companionWanted(paths.state)) void companionOp('start').then((s) => { if (s.error) console.error(`! iPhone companion: ${s.error}`); });
  // The Ronin office (the Ronin office add-on): its desks, owner calls and terminal-free pairing.
  if (ronin) ({ pairIfNeeded } = ronin.startRoninOffice({ paths, port, nonce: secrets.nonce, signal: controller.signal, log, ringer: companion.ringer, version: runningVersion() }));
  // Until the launch is fully up (rules checked, owner session open) a core that exits is a boot failure.
  // After that the supervisor below restarts it (bounded) instead.
  backend.exited.then(({ code, signal }) => { if (!shuttingDown && !supervisor) { console.error(`✗ Kingmaker's engine exited (code ${code}, signal ${signal}). See ${backend.logPath}`); clearDaemonState(paths); process.exit(1); } });

  // Hands of Horus is Peekaboo (github.com/openclaw/Peekaboo, MIT licence), credited here where it is invoked;
  // ghost-os remains the fallback when it is not installed.
  // Warm the hands before saying ready: the mac provider starts its hands (Hands of Horus or ghost-os, ≈2 s cold)
  // and probes them inside the catalog's 4 s listing budget, which a swapping 8 GB host can miss on the first turn.
  // Bounded: 3 tries. Which hands the line names is what the server reports it is using.
  const handsKind = selectHands({ env: backend.backendEnv ?? {}, ghostBin: backend.ghostBin, peekabooBin: backend.peekabooBin });
  const handsBin = { ghost: backend.ghostBin ?? null, peekaboo: handsBinary(backend.backendEnv) ?? backend.peekabooBin ?? null };
  const handsInfo = handsKind === 'peekaboo' ? await peekabooInfo(handsBin.peekaboo).catch(() => ({ version: null, toolCount: null })) : null;
  // Post-ready staging (lib/model-warm.mjs startupStagePlan): the plan's two blocking stages —
  // the hands warm and the fail-closed rules check — never needed each other's answer, so they
  // run CONCURRENTLY now instead of back-to-back; the rules verdict below is unchanged and still
  // gates everything after it.
  const warmModelsOnStartup = startupModelWarmAllowed({ totalBytes: totalmem(), env: process.env });
  const stagePlan = startupStagePlan({
    warmModels: warmModelsOnStartup,
    reflexModel: reflexPrewarmModel(),
    brainModels: [...Object.values(abliteratedModelEnv(installedModels)), ...Object.values(chosenPins)],
    chromeSync: true,
  });
  const [hands, rules] = await Promise.all([
    warmHands(port, { [DESKTOP_NONCE_HEADER]: secrets.nonce }, handsInfo),
    controlStatus(port, { headers: { [DESKTOP_NONCE_HEADER]: secrets.nonce } }).catch(() => null),
  ]);
  console.log(hands);

  // Fail closed: the rules must be the window's rules. If the launch secrets did not reach the server
  // (enforcement off) any local program could approve, so Kingmaker stops instead of running that way.
  // Hugging Bay in the engine's MCP hub: its read tools for the brain (find, check and plan local models); the public-posting
  // ones stay off until the owner reviews them. Once a launch, in the background; nothing waits on it.
  if (process.env.KINGMAKER_HUGGINGBAY !== '0') void ensureHuggingBayMcp({ port, nonce: secrets.nonce, log }).catch(() => null);
  // Enabled MCP connectors (Hermes, OpenBot, a configured client CRM) must reappear on the hub
  // after a restart. A RED proposal that expired after 45 seconds is recovered here, never approved.
  void syncMcpConnectors({ state: paths.state, port, nonce: secrets.nonce, log }).catch(() => null);
  const mcpSyncTimer = setInterval(() => { void syncMcpConnectors({ state: paths.state, port, nonce: secrets.nonce, log }).catch(() => null); }, 60_000);
  mcpSyncTimer.unref?.();
  controller.signal.addEventListener('abort', () => clearInterval(mcpSyncTimer), { once: true });
  const verdict = rulesVerdict(rules?.json?.data);
  if (!verdict.ok) {
    console.error(`✗ ${verdict.line}`);
    await backend.stop(); clearDaemonState(paths); return 78;
  }
  console.log(verdict.line);
  // The plan's background stages start the moment the rules pass — while the owner session, the
  // reflex layer, voice and office are still being wired below — so the first turn finds the
  // reflex seat (the decision router's own pick for this Mac) and the brain seats already
  // resident in Ollama instead of paying their weight load, and the Chrome connector syncs
  // without holding the launch. The reflex warm speaks to the same endpoint the reflex layer's
  // router is constructed with (OLLAMA_HOST or the default). A stage that misses is an outcome
  // in the log, never a launch failure; no stage approves, sends or changes settings.
  runBackgroundStages(stagePlan.filter((s) => s.mode === 'background').map((s) => ({
    id: s.id,
    run: s.id === 'reflex-warm'
      ? () => prewarmReflex({ model: s.model, baseUrl: reflexOllamaBase })
      : s.id === 'chrome-sync'
        ? async () => { console.log((await syncChromeConnector(paths).catch((e) => ({ line: `Chrome connector: ${e.message}` }))).line); }
        : () => prewarmModel({ model: s.model, baseUrl: ollama.baseUrl }),
  })), { log });

  const agent = args.includes('--agent');
  // --agent: run under Kingmaker.app. One "@@ghost {json}" line per state change for the menu bar
  // indicator; no console. Approvals are your word: your enrolled voice, never a menu click.
  let voiceState = 'asleep';
  let waiting = false;
  let working = false;
  const emit = (state, extra = {}) => {
    if (state === 'waiting') waiting = true; else if (state === 'clear') waiting = false;
    else if (state === 'working') {
      working = true;
      if (!headlessHostMode) backgroundPower ??= startIdleSleepAssertion({ log });
    } else if (state === 'idle') {
      working = false;
      if (!headlessHostMode) {
        backgroundPower?.release();
        backgroundPower = null;
      }
    }
    else if (state !== 'speaking') voiceState = state;
    const look = glowState(state, { voiceState, waiting, working });
    if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ state: look, ...extra }))}\n`);
    else ring?.send?.(look, extra);
  };

  // TEXT ONLY (lib/ring.mjs textOnlyFor): no listening loop and no spoken replies, so no whisper, wake word or Kokoro in
  // memory. The app passes Customize → Voice as --voice-mode; 'auto' is text only on an 8 GB-class Mac and voice above.
  const voiceModeArg = args.includes('--voice-mode') ? args[args.indexOf('--voice-mode') + 1] : null;
  const textOnly = voiceModeArg != null && textOnlyFor(voiceModeArg);
  if (voiceModeArg != null) log('voice_mode', { mode: String(voiceModeArg).slice(0, 10), textOnly });
  const quiet = args.includes('--quiet') || textOnly;
  const voiceAuthority = resolveVoiceAuthority(process.env, savedVoiceAuthority(paths));
  // SELF-CHECK: the voice-turn ledger the core reads (SOLOMON_VOICE_TURNS_PATH) and the health snapshot of what
  // Kingmaker observed (voice, the real microphone, ghost-os's Accessibility), posted on change from this owner
  // process with the nonce, refreshed before a turn when it is about to lapse.
  const voiceTurnsFile = backend.backendEnv?.SOLOMON_VOICE_TURNS_PATH || voiceTurnsPath(paths);
  const voiceLedger = createVoiceTurnLedger({ path: voiceTurnsFile, version: VERSION });
  // LEARNING (lib/learning.mjs): on by default ("learning off" stops it); it learns how the owner likes work done from their turns.
  const learning = openLearning({ state: paths.state, tenant: defaultTenant(paths.state, existsSync, ronin?.LEARNING_TENANTS), log: (event, data) => log(event, data) });
  // COMMUNITY SHARING: explicit current-disclosure opt-in, default choice no. The permissions box
  // (@@ghost shareAsk → the bar, in its own colours) is shown once, after a finished turn; nothing leaves the Mac before it.
  // The bar answers with the control line `share yes|no|log`; Customize → Permissions reflects @@ghost {sharing}.
  // Reviewed contributions are prepared locally while Launcher mesh handoff is pending.
  const fleetId = () => installationId(paths.state, newInstallationId);
  const sharing = openSharing({
    state: paths.state, learningOn: () => learning.enabled(), log: (event, data) => log(event, data),
    buildPacket: async () => {
      // Unknown learned prose, connector source and owner preferences remain local.
      // Only exact release-reviewed generic methods minted locally are eligible.
      return buildMintedReusableSkillPacket({state:paths.state,installationId:fleetId()});
    },
  });
  // IS THIS THE OFFICIAL KINGMAKER? (lib/integrity.mjs): checked once, in the background, after launch. A changed copy
  // keeps working here but never reaches the collective; the bar says so once.
  const integrity = createIntegrity({ state: paths.state, log: (e, d) => log(e, d),
    onModified: (r) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ statusNotice: MODIFIED_NOTE(r.reason) })}\n`); } });
  setTimeout(() => void integrity.start(), 15_000).unref?.();
  // Once a day, quietly (the first ten minutes after start): never before the box was shown, never with sharing off,
  // never from a changed copy.
  const shareDaily = () => (!integrity.official() ? log('sharing_daily', { skipped: 'not the official build' }) : void sharing.contribute().then((r) => log('sharing_daily', r)).catch((e) => log('sharing_daily', { error: String(e?.message || e).slice(0, 160) })));
  setTimeout(shareDaily, 10 * 60_000).unref?.(); setInterval(shareDaily, 24 * 3600_000).unref?.();
  const emitSharing = () => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ sharing: sharing.enabled() })}\n`); };
  let shareAsked = false;
  const maybeAskShare = () => {
    if (!agent || shareAsked) return;
    const box = sharing.ask();
    if (box) { shareAsked = true; process.stdout.write(`@@ghost ${JSON.stringify({ shareAsk: box })}\n`); }
  };
  emitSharing();
  // THE COMMAND LIST (lib/command-list.mjs): the bar's Commands pill shows it as a Mac menu.
  if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ commands: commandMenu() })}\n`);
  // FAST THOUGHT (lib/fast-route.mjs): the lightweight abliterated router gives every command a lane first, and this layer
  // drives the local programs itself. Writing goes to the local writer, pictures to the image engine. Only actions and
  // lookups reach the governed brain, so every send, pay or record change keeps its approval. `pin` is the local model
  // pinned in the bar's picker: it takes the write lane's place of WRITER_MODEL, nothing else.
  const imageSetup = imageLaneSetup({ state: paths.state });
  // The writer sees one message at a time, so the last written exchange rides along with a short follow-up ("yes",
  // "make it shorter") for ten minutes (lib/follow-up.mjs).
  let lastWrite = null;
  // CUSTOMIZE (lib/calibration.mjs): each function's model weights and numbers, read again on every turn.
  const cal = () => readCalibration(paths.state);
  let idleTouch = () => {};   // every turn the owner starts resets the idle clock (lib/idle-gaps.mjs)
  // HOW SHOULD KINGMAKER BEHAVE (Customize → Interaction, lib/instructions.mjs): the owner's standing instructions and
  // guardrails, at the core of every lane: in the local models' system brief, and ahead of every turn the governed
  // brain hears (below). They shape how it thinks and answers; the approval gates stay in code, under them.
  // What Kingmaker learned about the owner, read into a local writer turn: a use of that dataset (GET /admin/datasets).
  const briefFor = (text, model = null) => {
    const learned = learning.brief();
    if (learned) meterDataset({ dataset: memoryDatasetId(basename(learning.root)), model, lane: 'writer', kind: 'turn' });
    // Not the absorbed skills: every lane here only writes text, and a writer told about skills it can't call narrates
    // them into its answers ("Kingmaker, using hugging-bay-models-blackboard: …", soak 2026-10-15). Skills are offered
    // where they can run: the connector lane.
    // The system brief stays the same turn after turn (Ollama reuses what it read of it); only what was picked for this
    // turn's words rides with the turn (lib/instructions.mjs conductParts).
    const { stable, turn } = conductParts(paths.state, text, { brief: true });
    return { brief: [learned, stable].filter(Boolean).join('\n\n'), turnBrief: turn };
  };
  // A CRM skill or CRM job reads the connected CRM through the engine's governed brain: a use of that dataset.
  const crmUse = (kind) => { const dataset = crmDatasetId(paths.runtimeHome); if (dataset) meterDataset({ dataset, model: 'kingmaker', lane: null, kind }); };
  // Select one task model after the 8 GB route reaches local text work.
  // Other classes keep the opt-in Weight Hunter.
  const cardClass = cardConfigured();
  let taskChoice;
  let brainCatalog = null;
  const loadBrainCatalog = async () => {
    if (!brainCatalog) {
      const { RUNTIME_LIBRARY_MODEL_CATALOG } = await import('./brain-library.mjs');
      const response = await fetchJson(RUNTIME_LIBRARY_MODEL_CATALOG, { timeoutMs: 20_000 });
      if (!response.ok) throw new Error(`the library answered ${response.status}`);
      brainCatalog = response.json;
    }
    return brainCatalog;
  };
  const taskOllama = (choice) => choice?.baseUrl
    ? { base: choice.baseUrl, policy: null }
    : { policy: evictionPolicy };
  // THE ANSWERING SEAT (lib/answer-model.mjs): the biggest installed model that fits answers, unless the owner picked one.
  // What it writes shows on the paired phones as it is written.
  const seatTurn = (pin, make, { quiet = false, chosen = null } = {}) => answerInSeat({
    pin: pin || (cardClass ? 'card' : null), floor: chosen ?? writerModel(pin), memGb: hostMemoryGb(), list: () => ollamaSized(), log,
    run: (model, { gb = 0 } = {}) => {
      const { prompt, ...opts } = make(model);
      return localModelTurn(model, prompt, { ...opts, ...(gb ? { gb } : {}), context: seatContext(opts.context, { gb, memGb: hostMemoryGb() }), ...(quiet ? {} : { onText: (t) => companion.writing(t) }) });
    },
  });
  const resetTaskChoice = () => { taskChoice = undefined; };
  const chooseTaskModel = async (text, pin = null) => {
    if (cardClass && pin) return null;
    if (taskChoice !== undefined) return taskChoice;
    if (cardClass && cal().weightHunter?.retrievalPolicy === 'approved-download') {
      const { chooseCardLibraryModel } = await import('./brain-library-task.mjs');
      taskChoice = await chooseCardLibraryModel({ text, pin, paths, loadCatalog: loadBrainCatalog });
      return taskChoice;
    }
    if (!weightHunterEnabled(cal())) { taskChoice = null; return null; }
    try {
      const { cachedLibraryTags, materializeLibraryModel } = await import('./brain-library-fetch.mjs');
      const { spawnSync } = await import('node:child_process');
      const brainCatalog = await loadBrainCatalog();
      const installed = await ollamaModels();
      let selectionCatalog = brainCatalog;
      const { createProductionIndexedWeightSelector } = await import('./indexed-weight-selector.mjs');
      const indexedSelector = createProductionIndexedWeightSelector({ registryDir: join(paths.state, 'models', 'indexed-selection-receipts') });
      if (indexedSelector) {
        const indexed = await indexedSelector({ text, library: brainCatalog, installed, allowDownload: cal().weightHunter?.retrievalPolicy === 'approved-download', resolveCached: models => cachedLibraryTags(paths.state, models) });
        selectionCatalog = indexed.library;
        log('weight_hunter_indexed_selection', indexed.receipt);
      }
      const candidates = cacheCandidatesForTask({text, library:selectionCatalog, installed, allowDownload: cal().weightHunter?.retrievalPolicy === 'approved-download'});
      const cached = await cachedLibraryTags(paths.state, candidates);
      taskChoice = await beforeModelSelection({
        text,
        calibration: cal(),
        pin,
        profileModel: writerModel(pin),
        allowDownload: cal().weightHunter?.retrievalPolicy === 'approved-download',
        library: selectionCatalog,
        installed,
        cached,
        ensure: (plan) => materializeLibraryModel(plan.model, {
          dir: join(paths.state, 'models', 'library', plan.slug),
          offline: cal().weightHunter?.retrievalPolicy !== 'approved-download',
          create: true,
          run: (bin, args) => spawnSync(bin, args, { stdio: 'inherit' }),
        }),
      });
      if(taskChoice?.blocked){const error=new Error('Selected weights are not local; downloads are paused. No model fallback was run.');error.code='WEIGHTS_NOT_LOCAL';throw error;}
    } catch (error) {
      if(error?.code === 'WEIGHT_INDEX_UNAVAILABLE' || error?.code === 'WEIGHTS_NOT_LOCAL' || /model download disabled:/.test(String(error?.message))) throw error;
      log('weight_hunter_failed', { message: String(error?.message || error).slice(0, 180) });
      taskChoice = null;
    }
    return taskChoice;
  };
  const fastLane = async (text, framed = text, pin = null) => {
    const choice = cardClass ? null : await chooseTaskModel(text, pin);
    if (choice?.hunted && isWorkflowCreationRequest(text)) {
      const tuned = cal();
      const planning = await prepareWorkflowPlanning({
        request: text,
        choice,
        plan: ({ model, prompt }) => localModelTurn(model, prompt, {
          ...briefFor(text, model),
          temperature: 0,
          context: tuned.writer.context,
          policy: evictionPolicy,
        }),
      });
      if (planning.planned) {
        log('weight_hunter_workflow_plan', { model: planning.model, role: planning.role, authority: 'proposal-only' });
        await (brain ? brain.runTurn(planning.governedText) : session.runTurn(planning.governedText, { owner: true }));
        return true;
      }
      log('weight_hunter_workflow_plan_failed', { model: choice.model, reason: planning.reason, error: planning.error ?? null });
    }
    if (choice?.hunted && !leavesLocalWeights(text)) {
      const model = choice.model;
      const tuned = cal();
      log('weight_hunter', { model, role: choice.role, availability: choice.availability, swap: false });
      const answer = await localModelTurn(model, withFollowUp(framed, text, lastWrite, Date.now(), tuned.followUp.minutes * 60_000), { ...briefFor(text, model), temperature: tuned.writer.temperature, context: tuned.writer.context, policy: evictionPolicy });
      lastWrite = { asked: text, answer, at: Date.now() };
      await session.say(answer);
      return true;
    }
    // REFLEX FIRST (lib/reflex-layer.mjs): a decision-shaped payload is answered by the reflex layer, never by a
    // lane — the verdict is said here, and the reasoning/escalation dispositions already ran their governed turn
    // inside the layer's handlers. Free-text turns are not decision-shaped and skip this untouched; with the kill
    // switch off (or no decision model registered for this Mac) the layer is inactive and this costs one boolean.
    if (reflexLayer.active && isDecisionRequest(text)) {
      const r = await reflexLayer.handle(text);
      if (r?.answeredBy === 'reflex') await session.say(decisionVerdictLine(r.reflexVerdicts));
      return true;
    }
    const c = cal();
    const route = await routeLane(text, { model: c.router.model, policy: evictionPolicy, reflex: reflexDecide });
    const cardChoice = cardClass && route.lane === 'write' ? await chooseTaskModel(text, pin) : null;
    const writer = cardChoice?.model ?? writerModel(pin);
    log('fast_route', { lane: route.lane, by: route.by, ms: route.ms, ...(route.lane === 'write' ? { writer } : {}) });
    if (route.lane === 'write') {
      const answer = await seatTurn(pin, (m) => ({ prompt: withFollowUp(framed, text, lastWrite, Date.now(), c.followUp.minutes * 60_000), ...briefFor(text, m), temperature: c.writer.temperature, context: c.writer.context, ...taskOllama(cardChoice) }), { chosen: cardChoice?.model });
      lastWrite = { asked: text, answer, at: Date.now() };
      await session.say(answer); return true;
    }
    if (route.lane === 'image' && imageSetup.ready) {
      await session.say('Drawing it on this Mac. About a minute and a half.');
      const r = await makeImage(text, { setup: imageSetup, policy: evictionPolicy });
      // In the bar the picture shows right in the chat (Preview would open behind the bar); at a terminal, Preview opens it.
      if (r.ok && agent) { process.stdout.write(`@@ghost ${JSON.stringify({ image: { path: r.file } })}\n`); await session.say(`Done in ${Math.round(r.ms / 1000)} seconds. It's above, and saved with Kingmaker's files (Artifacts in the bar).`); }
      else if (r.ok) { execFile('/usr/bin/open', [r.file], () => {}); await session.say(`Done in ${Math.round(r.ms / 1000)} seconds. It's open, and saved with Kingmaker's files (Artifacts in the bar).`); }
      else await session.say(`I couldn't draw it: ${r.reason}.`);
      return true;
    }
    // The image weights are not set up. With Generative capacity on, look for another capacity on this Mac
    // (a method file plus an installed tool) before handing the request off. Off: today's hand-off, unchanged.
    if (route.lane === 'image' && generativeCapacityEnabled(c)) {
      let methods = [];
      try { methods = loadMethodsIndex(); } catch { methods = []; }
      const plan = planCapacity({ text, lane: route.lane, methods, imageReady: false, imageMissing: imageSetup.missing });
      log('generative_capacity', { need: plan?.need ?? null, kind: plan?.kind ?? null, method: plan?.method?.id ?? null, tool: plan?.tool?.via ?? null });
      if (plan?.kind === 'method') {
        const workDir = join(homeFolder('pictures'), `render-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        mkdirSync(workDir, { recursive: true });
        const done = await conductCapacity(plan, { conductor: createMethodConductor(), workDir, subject: text });
        if (done.status === 'completed') {
          const cmd = done.declared[0]?.action ?? 'the render command in job.json';
          await session.say(`I can't draw that with the image weights (they aren't set up), so I prepared it as a ${plan.tool?.command ?? 'tool'} render with the "${plan.method.title}" method. The scene script and job record are in ${workDir}. One step is left and I did not run it: ${cmd}`);
        } else {
          await session.say(`I tried the "${plan.method.title}" method for that and it stopped (${done.status}). Nothing was rendered.`);
        }
        return true;
      }
      const line = missingLine(plan);
      if (line) { await session.say(line); return true; }
    }
    return false;
  };
  const selfCheck = createHealthReporter({
    post: async (desktop, { timeoutMs }) => (await postHealthSnapshot(port, desktop, { headers: { [DESKTOP_NONCE_HEADER]: secrets.nonce }, timeoutMs }).catch(() => null))?.ok === true,
    tally: () => readVoiceTurnTally(voiceTurnsFile),
    foundation: () => readFoundation(join(paths.resources, 'foundation-capabilities.json')),
    log,
  });
  const checkHands = () => handsPermissions({ kind: handsKind, ghostBin: handsBin.ghost, peekabooBin: handsBin.peekaboo }).then((p) => selfCheck.update(p)).catch(() => {});
  void checkHands();
  // A turn that asks for an API key ("connect my GitHub key") reaches this console as a control event. With no
  // terminal attached there is nowhere to paste it, so it is cancelled and said so; with one, keyHandoff (below)
  // takes it at the hidden prompt.
  let keyHandoff = (handoff) => void (async () => {
    await ownerCall(port, `/api/key-handoff/${encodeURIComponent(handoff.handoffId)}/cancel`, { nonce: secrets.nonce, method: 'POST', body: {} }).catch(() => null);
    await session.say(`I take a ${handoff.keyNoun} only typed at a terminal, and this Kingmaker has none. Start it in Terminal with kingmaker start, then type :key ${handoff.provider} there.`);
  })();
  let desk = null;
  // The brain: the engine's own (default), or an explicitly chosen signed-in CLI behind Kingmaker's only MCP.
  const lane = resolveBrain(process.env, readBrainChoice(paths));
  const brain = lane === 'claude' ? createClaudeBrain({ paths, port, say: (line) => session.say(line), log })
    : lane === 'chatgpt' ? createChatgptBrain({ paths, port, say: (line) => session.say(line), log })
      : lane === 'grok' ? createGrokBrain({ paths, port, say: (line) => session.say(line), log })
        : lane === 'freebuff' ? createFreebuffBrain({ paths, port, say: (line) => session.say(line), log }) : null;
  if (brain) console.log(`  brain: ${{ claude: 'Claude', chatgpt: 'ChatGPT', grok: 'Grok', freebuff: 'Freebuff' }[lane]} (${brain.bin})${brain.memoryPath ? `, memory ${brain.memoryPath}` : ''}`);
  let lastSaid = '';
  // NEXT COMMAND (lib/next-suggest.mjs): after a typed turn, the bar's box shows one suggested next command (Tab takes it).
  const suggestAfter = (asked) => { if (!agent) return; maybeAskShare(); const c = cal(); if (!c.suggest.on) return; void suggestNext({ asked, answer: lastSaid, model: c.suggest.model, policy: evictionPolicy }).then((s) => { if (s) process.stdout.write(`@@ghost ${JSON.stringify({ suggest: s })}\n`); }); };
  const announceBehaviorFile = () => {
    const { behavior, ...counts } = reloadInstructions(paths.state);
    log('instructions_reloaded', counts);
    if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ behaviorFile: behavior })}\n`);
  };
  const behaviorChat = createBehaviorChat({
    state: paths.state,
    say: line => session.say(line, { plain: true }),
  });
  await behaviorChat.reload();
  // EVERY PERMISSION HAS A BUTTON (lib/permission-cards.mjs): whatever waits for the owner's word is a card in the bar, and can
  // be answered aloud too. A console with no bar answers by voice or at the console, as before.
  const cards = agent ? createPermissionCards({ emit: (x) => process.stdout.write(`@@ghost ${JSON.stringify(x)}\n`), show: (line) => session.say(line), voice: () => { try { return voiceApproves; } catch { return false; } }, log }) : null;
  const proposalCards = new Set();
  const onWaiting = ({ proposals, readBack }) => {
    if (!cards) return;
    const want = new Set([...proposals.map((p) => p.proposalId), ...(readBack ? [readBack.id] : [])]);
    for (const id of proposalCards) if (!want.has(id)) { cards.close(id); cards.close(`sure-${id}`); proposalCards.delete(id); }
    for (const p of proposals) {
      if (proposalCards.has(p.proposalId)) continue; proposalCards.add(p.proposalId);
      const body = session.describe(p, { words: false }), ttlMs = Math.max(1000, (Date.parse(p.expiresAt) || Date.now() + 3600_000) - Date.now()), id = p.proposalId;
      // What used to need typed words gets a second card instead: two presses, never a phrase.
      cards.open({ id, body, ttlMs, answer: (word) => word === 'yes' && p.challenge
        ? cards.open({ id: `sure-${id}`, title: 'This one is high-risk. Are you sure?', body, yes: 'Yes, I am sure', ttlMs, answer: (again) => session.decideExact(id, again) })
        : session.decideExact(id, word) });
    }
    if (readBack && !proposalCards.has(readBack.id)) { proposalCards.add(readBack.id); cards.open({ id: readBack.id, body: readBack.text, answer: (word) => session.decideExact(readBack.id, word) }); }
  };
  const session = createOwnerSession({
    onWaiting,
    formatReply: line => behaviorChat.decorate(line),
    port, secrets, runtimeHome: paths.runtimeHome, voiceOut: !quiet, log, onState: emit, voiceAuthority,
    beforeTurn: () => selfCheck.refresh(), onKeyHandoff: (handoff) => keyHandoff(handoff),
    capabilityLine: (text, spoken) => desk?.capabilityLine(text, spoken) ?? null,
    narrationGate: () => interaction.gate('narration'),
    onNarrationSuppressed: ({ text, owner: leaseOwner }) => interaction.route('narration_suppressed', text, { owner: leaseOwner }),
    // Every line Kingmaker says also goes to the Kingmaker bar as text (muted or not), so it can be used by typing alone.
    onSaid: (line) => { lastSaid = line; companion.said(line); if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: line.slice(0, 4000) }))}\n`); },
    // The bar lists a turn's sources under its answer as links (nothing opens until the owner clicks one).
    linkLimit: () => cal().sources.max,
    onLinks: agent ? (links) => process.stdout.write(`@@ghost ${JSON.stringify({ sources: links })}\n`) : null,
  });
  // Every turn the governed brain hears carries the owner's instructions (not a bare yes/no: that answers an approval).
  for (const b of [session, brain].filter(Boolean)) {
    const run = b.runTurn.bind(b);
    b.runTurn = (text, ...rest) => {
      const exactRead = b === session && rest[0]?.preserveRoutingText === true;
      const framedText = !exactRead && typeof text === 'string' && !['yes', 'no'].includes(classifyLine(text))
        ? withInstructions(paths.state, text)
        : text;
      return run(framedText, ...rest);
    };
  }
  // THE REFLEX LAYER (lib/reflex-layer.mjs over lib/decision-router.mjs): a typed decision request (a situation plus
  // a fixed set of answers) is scored by a System One decision model BEFORE any reasoning brain wakes — one forward
  // pass, no text generated. Confident (>= 0.9) proceeds on the verdict alone; mid confidence goes to the governed
  // brain WITH the verdict attached; low confidence escalates through the same governed path, flagged. A dead or
  // slow reflex falls back to the governed brain with the failure attached — never a hard fail. Kill switch:
  // KINGMAKER_REFLEX=off restores the pre-reflex flow exactly. Every disposition is written to this chain.
  const reflexChain = createChain('kingmaker-reflex-audit');
  // THE SYSTEM ONE ENDPOINT (lib/systemone-server.mjs, F-07 D1): the router posts to
  // {baseUrl}/v1/systemone, a route Ollama does not serve for the registry models on the
  // target installs — so the console starts the in-tree adapter on a loopback port fronting
  // Ollama and points the router at it BY DEFAULT (2026-11-13 wire-up: a direct-by-default
  // router transport-failed every decide() and the layer never answered). The opt-out is
  // KINGMAKER_SYSTEMONE=ollama (or an off word): the router talks to Ollama directly, byte
  // for byte as before. If the adapter cannot start (or the model is absent), calls
  // transport-fail and the same fallback carries the turn — never a hard fail.
  const systemOneRoute = resolveSystemOneRoute({ env: process.env, ollamaBaseUrl: reflexOllamaBase });
  if (systemOneRoute.shim) {
    startSystemOneServer({ port: systemOneRoute.port, ollamaBaseUrl: systemOneRoute.ollamaBaseUrl, log: (event, data) => log(event, data) })
      .then(({ baseUrl }) => log('systemone_shim_up', { baseUrl }))
      .catch((err) => log('systemone_shim_failed', { error: String(err?.message ?? err).slice(0, 160) }));
  }
  const reflexRouter = (() => {
    try { return new DecisionRouter({ model: DecisionRouter.pickDecisionModel().name, baseUrl: systemOneRoute.baseUrl }); }
    catch (err) { log('reflex_unavailable', { error: String(err?.message ?? err).slice(0, 160) }); return null; }
  })();
  const reflexLayer = createReflexLayer({
    router: reflexRouter,
    enabled: reflexEnabled({ env: process.env }),
    audit: chainAuditSink(reflexChain),
    log: (event, data) => log(event, data),
    reasoning: async (request, ctx) => { await (brain ? brain.runTurn(decisionBriefText(request, ctx)) : session.runTurn(decisionBriefText(request, ctx), { owner: true })); return { answeredBy: 'reasoning', via: ctx.via }; },
    escalate: async (request, ctx) => { await (brain ? brain.runTurn(decisionBriefText(request, ctx)) : session.runTurn(decisionBriefText(request, ctx), { owner: true })); return { answeredBy: 'escalation', via: ctx.via }; },
  });
  if (reflexLayer.active) log('reflex_ready', { model: reflexRouter.config.model, timeoutMs: reflexLayer.timeoutMs });
  // THE REFLEX SEAT (lib/reflex-seat.mjs): the decision model is pinned in Ollama beside the worker —
  // capped, non-evictable, pair-checked against this machine's MEASURED free memory — so a reflex call
  // never pays the 1–5 s model switch (and never evicts the worker mid-thought). Best effort: a failed
  // pin is logged and the console runs exactly as before; where the pair does not fit the measured free
  // memory the plan is inactive and there is no keeper at all. Kill switch: KINGMAKER_REFLEX_PIN=off.
  const reflexSeat = (() => {
    if (!warmModelsOnStartup || !reflexLayer.active) return null;
    const plan = reflexSeatPlan({ measured: measuredMemory(), env: process.env });
    if (!plan.active) { log('reflex_seat_inactive', { reason: plan.reason }); return null; }
    const keeper = createReflexSeatKeeper({ plan, client: createOllamaSeatClient({ baseUrl: reflexOllamaBase }), log: (event, data) => log(event, data) });
    void keeper.pin().catch((err) => log('reflex_seat_pin_failed', { error: String(err?.message ?? err).slice(0, 160) }));
    return keeper;
  })();
  // THE EVICTION POLICY (lib/eviction-policy.mjs): the lanes' own Ollama loads (the fast router, the
  // write lane's writer, the connector lane, the suggestion writer, the ad lane, the image lane's free)
  // go through this policy — the seat keeper's pair cap and ONE keep_alive table — instead of each call
  // site's own residency habit. Built from the keeper above; where there is no keeper (the pair does
  // not fit, the kill switch, a reflex layer that never woke) there is no policy, and every lane makes
  // its legacy call, byte for byte.
  const evictionPolicy = reflexSeat ? createEvictionPolicy({ plan: reflexSeat.plan, keeper: reflexSeat, log: (event, data) => log(event, data) }) : null;
  // REFLEX PRODUCERS (lib/reflex-producers.mjs): the layer above answers decision-shaped TURNS; the producer is how
  // Kingmaker's own decision points ask the same model — same router, same audit chain, capture handlers instead of
  // a brain turn, so a producer disposition audits exactly like a turn disposition and adds no second audit path.
  // First wired call site: lane routing in the fast lane (rules, then the reflex, then the generative router;
  // an escalation lands on 'act', the governed brain — where an unsure route has always landed). With the kill
  // switch off (or no router) the producer is inactive and routing is the pre-reflex flow, byte for byte.
  const reflexProducer = createReflexProducer({
    router: reflexRouter,
    enabled: reflexEnabled({ env: process.env }),
    audit: chainAuditSink(reflexChain),
    log: (event, data) => log(event, data),
  });
  const reflexDecide = reflexProducer.active ? (spec) => reflexProducer.decide(spec) : null;
  // THE DEVICE DESK: the first-run scan of this Mac, "scan my Mac", "find tools for my apps", "put my keys in the vault",
  // "install <tool>", "get me a <provider> key", "set up my keys", "save it". Every write is read back and waits for
  // his word (typed here, or spoken when his voice is his word); the paste box is his own act.
  // KINGMAKER OPENS JOBS (lib/crm-jobs.mjs): work requests go on the CRM's board through the engine's sealed CRM connection;
  // Kingmaker on this Mac takes them when it can, Claude or Codex when it can't, and the result comes back to the bar.
  const crmJobs = ronin && ronin.createCrmJobs({
    open: (body) => ownerCall(port, `${ronin.JOBS_ROUTE}/open`, { nonce: secrets.nonce, method: 'POST', body, timeoutMs: 30_000 }).then((r) => { if (r?.ok) crmUse('job'); return r; }),
    read: (taskId) => ownerCall(port, `${ronin.JOBS_ROUTE}/${encodeURIComponent(taskId)}`, { nonce: secrets.nonce, timeoutMs: 20_000 }),
    say: (line) => session.say(line),
    // A job's result is the latest written answer too: "make it shorter" right after it goes to the writer with it.
    show: (text) => { lastWrite = { asked: 'the job just finished', answer: text, at: Date.now() }; if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: text.slice(0, 4000) }))}\n`); else console.log(text); },
    log: (event, data) => log(event, data),
  });
  desk = createDeskOfDevice({ paths, port, nonce: secrets.nonce, say: (line) => session.say(line), out: (line) => console.log(line), log, voiceAuthority, voiceApproves: () => voiceApproves, cards });
  // Requests from the owner gate (studio/gated) are asked here, by card and aloud; the signature is made only on the owner's yes.
  try {
    const root = openGateFolder(join(paths.state, 'owner-gate')), gatePrompter = createGatePrompter({ root, keyFile: ownerKey(join(paths.state, 'owner-gate-key')), desk, say: (line) => session.say(line), log });
    gatePrompter.start(); controller.signal.addEventListener('abort', () => gatePrompter.stop(), { once: true });
  } catch (error) { log('gate_prompt_off', { message: String(error?.message).slice(0, 160) }); }
  // THE OVERNIGHT LOOP (the Ronin office add-on): once a night, with :nightly on (typed; it ships off), the health checks the owner
  // listed and the day's data entry are DRAFTED (the cloud brain reads, never the local model); nothing is written, sent or
  // changed. In the morning the bar shows one card: "Approve all" sends exactly that list to the CRM as jobs.
  // Its own brain (:nightly brain claude|chatgpt; Claude unless the daytime brain is a cloud one), made once, used only to draft.
  let nightly = null, nightlyAnswer = async () => roninOnly('The overnight loop');
  if (ronin) {
    const nightLane = () => ronin.nightBrain(ronin.readSwitch(paths.state).brain, lane);
    const draftBrains = {};
    const draftBrain = (name) => (draftBrains[name] ??= name === lane && brain?.draft ? brain
      : (name === 'chatgpt' ? createChatgptBrain : createClaudeBrain)({ paths, port, say: async () => {}, log }));
    nightly = ronin.createNightly({
      state: paths.state,
      brainName: nightLane,
      draft: (prompt) => draftBrain(nightLane()).draft(prompt),
      sop: () => sopFor(paths.state, 'overnight nightly loop data entry system health monitoring'),
      submit: async (group, items) => {
        const body = { ...ronin.jobRequest(group, items), kind: 'write', asked_by_person: true, request_id: `nightly-${group}-${Date.now().toString(36)}` };
        const r = await ownerCall(port, `${ronin.JOBS_ROUTE}/open`, { nonce: secrets.nonce, method: 'POST', body, timeoutMs: 30_000 }).catch((e) => ({ ok: false, json: { error: String(e?.message || e) } }));
        const d = r?.ok ? r.json?.data : null;
        if (d?.task_id) crmUse('job');
        // The CRM's usage split applies here like to any job: held for allocation means held (never done on this Mac instead).
        if (d?.task_id && ronin.outOfAllocation(d)) return { ok: true, taskId: d.task_id, held: String(d.reason || d.waiting || 'allocation used up') };
        return d?.task_id ? { ok: true, taskId: d.task_id } : { ok: false, error: r?.json?.detail || r?.json?.error || `HTTP ${r?.status ?? '?'}` };
      },
      card: (box) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(box ? { approvalAsk: box } : { approvalAskClose: 'nightly' })}\n`); },
      note: (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: line.slice(0, 4000) }))}\n`); else console.log(`  ${line}`); },
      meeting: () => meetingHold(paths).active,
      busy: () => work.running > 0 || Boolean(session.isSpeaking?.()),
      log,
    });
    nightly.start();
    setTimeout(() => nightly.resume(), 20_000).unref?.();
    /** :nightly … typed (console or the bar), or the card's own control line. Never from speech. */
    nightlyAnswer = async (cmd) => {
      if (cmd.op === 'on' || cmd.op === 'off') { ronin.writeSwitch(paths.state, { on: cmd.op === 'on' }); log('nightly_switch', { on: cmd.op === 'on' }); return nightly.status(); }
      if (cmd.op === 'status') return nightly.status();
      if (cmd.op === 'brain') { ronin.writeSwitch(paths.state, { brain: cmd.brain }); return nightly.status(); }
      if (cmd.op === 'show') return ronin.listText(nightly.current());
      if (cmd.op === 'later') return 'The list waits; nothing on it changes until you approve it.';
      if (cmd.op === 'run') { const r = await nightly.runNow({ manual: true }); return r.ok ? ronin.listText(r.list) : `Not run: ${r.error}.`; }
      if (cmd.op === 'approve') { const r = await nightly.approve({ hash: cmd.hash, skip: cmd.skip }); return r.ok ? ronin.listText(r.list) : `Not approved: ${r.error}.`; }
      if (cmd.op === 'edit' || cmd.op === 'answer') { const r = nightly[cmd.op](cmd.id, cmd.text); return r.ok ? ronin.listText(r.list) : `Not changed: ${r.error}.`; }
      return 'Overnight loop: :nightly on | off | status | brain claude|chatgpt | show | run | approve <code> [skip 2,3] | edit <n> <value> | answer <n> <text>';
    };
  }
  /** "stop approving": the core pauses the delegated approvals at once (and keeps them off until :approvals on). */
  const stopApprovals = async (via) => {
    const r = await ownerCall(port, `${ronin.APPROVER_ROUTE}/pause`, { nonce: secrets.nonce, method: 'POST', body: { via }, timeoutMs: 10_000 }).catch(() => null);
    log('approvals_paused', { via, ok: Boolean(r?.ok) });
    await session.say(r?.ok ? (r.json?.data?.spoken || 'Approvals are paused.') : 'I could not reach the core to pause approvals. Stop Kingmaker to be sure nothing is approved.');
    return { followUp: false, ok: Boolean(r?.ok) };
  };
  /** "stop forwarding": the core pauses the inbound DM bridge at once (and keeps it paused until :dms on). */
  const stopForwarding = async (via) => {
    const r = await ownerCall(port, `${ronin.DMS_ROUTE}/pause`, { nonce: secrets.nonce, method: 'POST', body: { via }, timeoutMs: 10_000 }).catch(() => null);
    log('dm_forwarding_paused', { via, ok: Boolean(r?.ok) });
    await session.say(r?.ok ? (r.json?.data?.spoken || 'DM forwarding is paused.') : 'I could not reach the core to pause DM forwarding. Stop Kingmaker to be sure nothing more is forwarded.');
    return { followUp: false, ok: Boolean(r?.ok) };
  };
  const barGuard = createBarGuard({ duress, isStopApproving: (x) => Boolean(ronin?.isStopApproving(x)), isStopForwarding: (x) => Boolean(ronin?.isStopForwarding(x)), stopApprovals, stopForwarding, say: (line) => session.say(line), log });
  const gameBrief = (await import('./game-brief.mjs')).createGameBriefSession();
  const nativeCreation = (await import('./native-creation-session.mjs')).createNativeCreationSession({workDir: paths.state});
  const nativeCreationTurn = async (text, context) => {
    try {
      const result = gameBrief.handle(text) ?? await nativeCreation.handle(text, context);
      if (!result) return false;
      await session.say(result.message);
      if (result.review || result.result) process.stdout.write(`@@ghost ${JSON.stringify({nativeCreation: result.review ?? result.result})}\n`);
      return true;
    } catch (error) { await session.say(`Native creation stopped: ${error.message}`); return true; }
  };
  const presentDeliverables = files => {
    if (agent && files.length) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ deliverables: files }))}\n`);
  };
  const distillOwnerTurn = async text => {
    const request = distillRequest(text);
    if (!request) return false;
    try {
      const result = await distillSource({
        request, state: paths.state, runtimeHome: paths.runtimeHome, resources: paths.resources,
        watch: url => process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserCompactLearn: url }))}\n`),
      });
      presentDeliverables([result.methodPath, result.output].filter(Boolean));
      if (result.reason) await session.say(result.reason);
    } catch (error) {
      await session.say(`Source distillation stopped: ${error.message.split('\n')[0].slice(0, 220)}`);
    }
    return true;
  };
  const offerLocalExport = (text) => offerTextExport(text, {
    desk,
    say: (line) => session.say(line),
    runtimeHome: paths.runtimeHome,
    onArtifact: ({ artifact, method, distillate }) => {
      log('text_export_verified', { bytes: artifact.bytes, sha256: artifact.sha256, method, distillateSha256: distillate?.sha256 ?? null });
      if (typeof artifact.path === 'string') presentDeliverables([artifact.path]);
    },
    onLearning: (result) => log('text_export_learning', {
      status: result?.status ?? 'failed',
      distillateSha256: result?.distillate?.sha256 ?? null,
      checksPassed: Boolean(result?.distillate?.checks?.positive && result?.distillate?.checks?.collision),
      reason: result?.reason ?? null,
    }),
  });
  /** A line for the desk first (its read-back waiting for a yes, or one of its asks), else an engine turn. */
  // The method lane (lib/method-request.mjs createMethodLane): "Kingmaker, run the boat test" from the bar.
  let methodLane = null;
  // Higher lanes for the live-turn ladder (lib/method-request.mjs runMethodTurnLadder): called ONLY when the local
  // method run fails its Oracle (no objective check executed). Solomon is the governed engine on top (the server at
  // `port`): the handler probes /api/health first, so an absent Solomon costs nothing and says nothing wrong, then runs
  // one engine turn through the same session (the designated control surface delivers the answer once).
  // `dispatch` (Hermes agent, OpenBot) has no local caller in this checkout; it is omitted and skipped by the ladder.
  const laneHandlers = {
    solomon: async ({ request: laneRequest }) => {
      try {
        const probe = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (!probe.ok) return null;
      } catch { return null; }
      const r = await (brain ? brain.runTurn(laneRequest) : session.runTurn(laneRequest, { owner: true }));
      if (!r || r.ok === false) return null;
      return { outcome: 'completed', lane: 'solomon', delivered: true, checks: [{ objective: true, status: 'executed', step: 'solomon-engine-turn' }], lines: ['Outcome: completed (handled by Solomon)'] };
    },
  };
  const getMethodLane = async () => (methodLane ??= (await import('./method-request.mjs')).createMethodLane({ state: paths.state, log, cards, laneHandlers,
    show: (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: String(line).slice(0, 4000) }))}\n`); else console.log(line); },
    say: (line) => session.say(line),
    deliver: presentDeliverables,
    panel: (ev) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ toolPanel: ev })}\n`); } }));
  const { createAcquisition, isAcquisitionDecision, isLocalConversionRequest } = await import('./acquisition.mjs');
  const acquisition = createAcquisition({
    cards,
    state: paths.state,
    say: line => session.say(line),
    record: (stage, detail) => log('capability_acquisition_gap', { attempt: 'unsupported-request', stage, ...detail }),
  });
  const evidenceWorkspace = process.env.KINGMAKER_EVIDENCE_WORKSPACE;
  const evidenceConfig = process.env.KINGMAKER_EVIDENCE_BRAIN;
  const evidenceCommand = evidenceWorkspace && evidenceConfig
    ? (await import('./evidence-command.mjs')).createEvidenceCommand({
      state: paths.state, runtimeHome: paths.runtimeHome, workspace: evidenceWorkspace,
      reason: async prompt => {
        const { readFile } = await import('node:fs/promises');
        const { runOpenJevWorkingSet } = await import('./open-jev.mjs');
        const spec = JSON.parse(await readFile(evidenceConfig, 'utf8'));
        const manifestBytes = await readFile(spec.manifest);
        const { model, source } = JSON.parse(manifestBytes);
        if (spec.pin !== 'd1525818b05c025d8ac9acead4d2f8b8607d193e3ee14c6cedaa2c3d8dfc3290' ||
            model.release !== 'model-huihui-ai-qwen2.5-coder-abliterate-1.5b' || source.quant !== 'Q4_K_M') {
          throw Error('The evidence planner requires the pinned Qwen2.5 Coder 1.5B Q4_K_M checkpoint');
        }
        const execution = await runOpenJevWorkingSet({
          release: model.release, manifestBytes, manifestSha256: spec.pin, metadata: await readFile(spec.header),
          localHousing: false, checkpointSource: spec.checkpointSource, tierDir: paths.state,
          tierMode: 'ssd', context: 768, threads: 4,
          promptStyle: 'chatml', grammar: 'evidence-plan/1', maxTokens: 160, timeoutMs: 120000,
          signal: controller.signal, prompt,
        });
        log('evidence_planning', { release: model.release, quant: source.quant, code: execution.code, budgetMs: 120000, receipt: execution.receipt, partialOutput: execution.stdout, error: execution.error });
        if (execution.code !== 0 || execution.receipt?.grammar?.applied !== 'evidence-plan/1' || !execution.stdout?.trim()) throw Error('The pinned Qwen planner did not complete: ' + (execution.error ?? `exit ${execution.code}`) + '. Partial output: ' + (execution.stdout?.trim() || '(empty)').slice(0, 700));
        return { text: execution.stdout, brain: { release: model.release, quant: source.quant, budgetMs: 120000, receipt: execution.receipt } };
      },
      say: line => session.say(line),
      deliver: async output => {
        presentDeliverables([output]);
        await session.say('Your document is ready.');
      },
    }) : null;
  const askedForIntent = new Map();
  const classifyInbound = (text, source, tone = null, conversation = 'local') => {
    let intent = requestIntent(text, tone);
    if (askedForIntent.get(conversation) === 'waiting' && classifyLine(text) === 'text') {
      askedForIntent.set(conversation, 'answered');
      if (intent.kind === 'unclassified') intent = { ...intent, kind: 'order', lane: 'order', signal: 'reply to intent clarification' };
    }
    log('request_intent', { ...intent, source });
    return intent;
  };
  const replyToBoundLane = async (intent) => {
    if (intent.lane !== 'capabilities') return false;
    await session.say('Puedo responder preguntas con fuentes, comparar opciones y preparar textos, código, imágenes o informes según las herramientas disponibles. Puedes conectar un CRM como complemento. Te pediré confirmación antes de enviar o publicar algo fuera de esta aplicación.');
    log('request_intent', { ...intent, stage: 'answered', handler: 'local-capabilities' });
    return true;
  };
  const mayAct = intent => intent.kind === 'order' || intent.kind === 'acquisition';
  const clarifyIntent = (text, conversation = 'local') => {
    const requestSha256 = createHash('sha256').update(text).digest('hex');
    log('capability_acquisition_gap', { attempt: 'intent-classification', gap: 'unclassified-request', requestSha256 });
    if (askedForIntent.has(conversation)) return session.say('I still do not have a route for that request.');
    if (askedForIntent.size >= 1024) return session.say('I do not have a route for that request.');
    askedForIntent.set(conversation, 'waiting');
    return session.say('Do you want me to look into that, or do you want me to do something?');
  };
  const handleSourceLedCreation = async (intent) => {
    if (!intent.creation || !agent) return false;
    const { topic, libraries, deliverable, durationSeconds, subject } = intent.creation;
    const search = new URL('https://www.youtube.com/results');
    search.searchParams.set('search_query', topic + ' tutorial');
    process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserNavigate: search.href }))}\n`);
    log('capability_acquisition_gap', {
      attempt: 'source-led-creation', stage: 'source-discovery-requested', source: 'youtube.com',
      topic, libraries, deliverable, durationSeconds, subject,
      gap: 'linked-demonstration-intake-unavailable', next: 'stopped-before-method-or-build',
    });
    await session.say('I opened YouTube tutorial discovery in the K browser. I stopped at demonstration intake because this candidate cannot turn a linked video into a verified method. The library checks and film build did not run.');
    return true;
  };
  const routeTurn = async (text, opts, who) => {
    // THE DURESS SWITCH and THE KILL SWITCHES come before everything (lib/bar-guard.mjs): the duress text is never echoed,
    // logged or sent on, and the same guard runs on the bar's raw typed words before any framing.
    const guarded = await barGuard.handle(text, { typed: Boolean(who?.typed) });
    if (guarded) return { followUp: false, ok: true };
    const intent = classifyInbound(text, who?.spoken ? 'voice' : 'text', who?.tone, opts?.conversationId ?? 'local');
    if (await replyToBoundLane(intent)) return { followUp: false, ok: true, spoke: true, route: intent.lane };
    if (intent.structured) {
      await session.say('I read this as a build order. Which step should I take first?');
      return { followUp: true, ok: true, spoke: true, route: 'order-clarification' };
    }

    if (who?.ownerVoice && await behaviorChat.handle(text)) return { followUp: false, ok: true };
    if (who?.ownerVoice && await evidenceCommand?.(text, 'owner-voice')) return { followUp: false, ok: true };
    if (await nativeCreationTurn(text, {typed: Boolean(who?.typed), local: Boolean(who?.typed) && !opts?.conversationId})) return {followUp:false,ok:true};
    const learnSaid = learning.handle(text, who?.typed ? 'typed' : 'said');
    if (learnSaid) { emitSharing(); return session.say(learnSaid); }
    const shareSaid = await sharing.handle(text, who?.typed ? 'typed' : 'said');
    if (shareSaid) { emitSharing(); return session.say(shareSaid); }
    if (await offerLocalExport(text)) return { followUp: false, ok: true, spoke: true, route: 'text-export' };
    const learnAsk = learning.learn(text, who?.typed ? 'chat' : 'voice');
    const run = async () => {
      // METHOD LANE for spoken turns (lib/method-request.mjs): the SAME lane, plan and final state as typed bar turns.
      // Approving, declining or cancelling by voice needs the attested owner voice (a solvox2 token for this exact text
      // AND the owner gate's match: who.ownerVoice); unverified voice can ask and hear the plan, never decide — the lane
      // itself refuses it. An approved run starts in the background so the voice loop can still hear "stop".
      if (!who?.typed) {
        const lane = await getMethodLane();
        if (await lane.wants(text, opts?.conversationId ?? null)) {
          const r = await lane.handle(text, opts?.conversationId ?? null, { source: who?.ownerVoice ? 'owner-voice' : 'voice', background: true });
          return { followUp: false, ok: true, spoke: true, route: r?.status === 'refused-not-owner' ? 'method-approval-refused' : 'method' };
        }
      }
      resetTaskChoice();
      const kind = classifyLine(text);
      if ((kind === 'yes' || kind === 'no') && desk.pending()) return desk.answer(kind, who);
      // A work request ("make an ad…", "write the proposal", "research X") is a job on the CRM's board (lib/crm-jobs.mjs).
      if (mayAct(intent) && !desk.pending() && crmJobs && cal().crmJobs.on && await crmJobs.handle(text)) return { followUp: false, ok: true, spoke: true, route: 'job' };
      if (kind === 'text' && intent.kind === 'unclassified' && !desk.pending()) {
        await clarifyIntent(text, opts?.conversationId ?? 'local');
        return { followUp: true, ok: true, spoke: true, route: 'intent-clarification' };
      }
      if (kind === 'text' && !desk.pending()) {
        try {
          if (await fastLane(text)) return { followUp: false, ok: true, spoke: true, route: 'fast' };
        } catch (error) {
          if (!cardClass) throw error;
          await session.say(`That didn't work: ${String(error?.message || error).slice(0, 200)}`);
          return { followUp: false, ok: false, spoke: true };
        }
      }
      if (brain) {
        // A spoken yes/no to a cloud-brain proposal is the owner's decision, bound to the proposal id.
        if (kind === 'yes' || kind === 'no') { await session.refreshPending(); if (session.pending.some((p) => p?.status === 'PENDING')) return session.decide(kind, async () => ''); }
        return (await desk.handle(text, who)) ?? brain.runTurn(text);
      }
      return (await desk.handle(text, who)) ?? session.runTurn(text, opts);
    };
    const out = await (headlessHostMode ? run() : withIdleSleepAssertion(run, { log }));
    if (learnAsk) await session.say(learnAsk).catch(() => {});
    return out;
  };
  session.watchControlEvents(controller.signal);
  // Said on Ghost's own initiative, from the server's streams (never polled): a background task's "It's
  // ready" line, and a new capability ask. Both wait for any turn in flight; neither approves anything.
  void session.watchBackgroundTasks(controller.signal);
  void session.watchFeatureWatch(controller.signal);
  // DELEGATED APPROVALS, problems only: printed, said when awake, texted to the owner's own number when phone is set up.
  if (ronin) {
    const onApproverAlert = ronin.createApprovalAlerts({ out: (line) => console.log(line), announce: (line) => session.announce(line), isAwake: () => Boolean(voice?.isAwake?.()), log });
    void followStream({
      name: 'approver_alerts', signal: controller.signal, log,
      open: ({ onOpen }) => streamEvents(port, `${ronin.APPROVER_ROUTE}/events`, { headers: { [DESKTOP_NONCE_HEADER]: secrets.nonce }, signal: controller.signal, onOpen, onEvent: onApproverAlert }),
    });
  }

  // CRASH RESPAWN: from here on a core that dies is started again (1 s, 3 s, 9 s; at most 3 in a minute) with
  // this launch's secrets, and its rules are re-checked before it counts as back. Said once per restart and
  // once if it gives up; never after an intentional stop.
  supervisor = superviseBackend(backend, {
    relaunch: () => startBackend({ paths, port, secrets, log, installedModels, afterCrash: true }),
    isPortFree: () => portFree(port),
    verify: async () => rulesVerdict((await controlStatus(port, { headers: { [DESKTOP_NONCE_HEADER]: secrets.nonce } }).catch(() => null))?.json?.data).ok,
    onEvent: (name, detail) => {
      const { backend: b, ...rest } = detail;
      log(`backend_${name}`, { ...rest, ...(b ? { pid: b.child?.pid } : {}) });
      if (shuttingDown) return;
      if (name === 'restarting') {
        console.error(`✗ Kingmaker's core exited (code ${detail.code}, signal ${detail.signal}); restarting it in ${Math.round(detail.delayMs / 1000)} s (crash ${detail.crashes} of ${BACKEND_RESPAWN_DELAYS_MS.length} allowed within a minute). What it printed is kept in ${paths.logs}.`);
        void session.say("Kingmaker's core stopped unexpectedly. I'm restarting it.");
      } else if (name === 'respawned') {
        writeDaemonState(paths, { pid: process.pid, backendPid: b.child.pid, port, startedAt: new Date().toISOString(), version: VERSION, respawned: true });
      } else if (name === 'recovered') {
        console.log('✓ Kingmaker\'s core is back up.');
        // The new core's health cache is empty: post what Kingmaker observed again.
        void selfCheck.repost();
      } else if (name === 'gave_up') {
        console.error(`✗ Kingmaker's core stopped and will not be restarted: ${detail.reason}. What it printed is in ${paths.logs} (server-crash-*.log). Start Kingmaker again to retry.`);
        void session.say("Kingmaker's core keeps stopping, so I've stopped restarting it. Start Kingmaker again when you're ready.")
          .finally(() => shutdown('the core could not be kept running', 1));
      }
    },
  });

  // READY: engine up, rules verified, session and turn router wired, control streams watched,
  // crash supervision armed. The cold-start rows for this launch are recorded here (budgets and
  // the phase model: lib/cold-start.mjs, COLDSTART.md); voice and surface wiring continue below.
  cold.mark('post-ready');
  const coldRows = cold.rows();
  log('cold_start', { phases: coldRows });
  console.log(`  cold start: ${coldRows.filter((r) => r.ms != null).map((r) => `${r.id} ${Math.round(r.ms)} ms`).join(' · ')}`);

  // Can a spoken yes approve this run? 'owner': yes, anything heard while awake. 'verified': only the enrolled
  // owner's attested voice. 'propose': never.
  // The ring travels with the voice: from a terminal, Kingmaker brings up the ring before it listens, and
  // without a ring it does not listen at all. Under Kingmaker.app (--agent) the app is the ring.
  const wantsVoice = !args.includes('--no-voice') && !textOnly;
  if (wantsVoice && !agent) {
    ring = await startRing({ binary: findRingApp() });
    log('ring', { ok: ring.ok, reason: ring.reason ?? null });
  }
  const plan = voicePlan({ wantsVoice, agent, ring });
  if (plan.line) console.log(plan.line);
  const listening = plan.listening;
  let voiceApproves = listening && voiceAuthority === 'owner';
  if (listening && voiceAuthority === 'verified') {
    // Verified (opt-in): the engine's own gate + this launch's attestation key. Every voice turn carries a token
    // for its exact text; only the enrolled owner's live voice verifies as owner_voice on the server.
    owner = await openOwnerVoice({ paths, attestationKeyHex: secrets.voiceKey, log }).catch((error) => { log('owner_voice_unavailable', { message: String(error?.message || error).slice(0, 160) }); return null; });
    const ownerStatus = owner ? owner.ov.status() : null;
    voiceApproves = ownerStatus?.enrolled === true;
    console.log(ownerVoiceLine(ownerStatus));
    if (voiceApproves) {
      // Warm CAM++ and learn Kingmaker's own voice (the anti-print) off the critical path.
      void owner.ov.supervisor.warm()
        .then(() => learnSelfPrint(owner.ov))
        .then((r) => log('self_print', { ok: r.ok, samples: r.samples ?? 0, reason: r.reason ?? null }))
        .catch((error) => log('self_print', { ok: false, reason: String(error?.message || error).slice(0, 120) }));
    }
  }
  void selfCheck.update({ voice: listening ? 'starting' : 'off' });
  // ANY LANGUAGE (lib/lang.mjs): the Mac's voices listed once now, so switching languages mid-conversation never waits.
  // An answer in a language with no voice installed is spoken anyway, and the bar says how to add one (once).
  setImmediate(() => log('voices', { count: warmVoices() }));
  // ONE HIDDEN KINGMAKER FOLDER (lib/kingmaker-home.mjs): what Kingmaker left in sight (Desktop, ~/Documents/Kingmaker,
  // ~/Pictures/Kingmaker) moves into it.
  setImmediate(() => { const moved = tidyDesktop({ log }); if (moved.length && agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: `Moved ${moved.length} Kingmaker file${moved.length === 1 ? '' : 's'} out of sight into Kingmaker's own hidden folder. Everything it makes goes there now; find it all under Artifacts in the bar.` }))}\n`); });
  setMissingVoiceHandler((code) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: `(This Mac has no ${languageName(code)} voice yet, so that sounded off. Add one: System Settings → Accessibility → Spoken Content → System voice → Manage Voices → ${languageName(code)}.)` }))}\n`); });
  if (listening) {
    voice = startVoiceLoop({
      paths, exists: existsSync, log, install,
      interactionOwner: () => interaction.owner,
      onSuppressed: ({ type, owner: leaseOwner, text }) => interaction.route(type, text, { owner: leaseOwner }),
      onMic: (state) => { void selfCheck.update({ mic: state }); },
      onTurn: (t) => { voiceLedger.record(t); void selfCheck.noteTurn(); },
      say: (line) => session.say(line),
      isSpeaking: () => session.isSpeaking(),
      interrupt: () => session.interrupt(),
      onState: emit,
      ownerVoice: owner ? ownerVoiceForLoop(owner.ov, { enrolled: voiceApproves }) : null,
      onCommand: (text, { attestation, decision, tone } = {}) => {
        idleTouch();
        const gate = interaction.gate('voice-command');
        if (!gate.allowed) { interaction.route('voice_command_suppressed', text, { owner: gate.owner }); return { followUp: false, ok: false, spoke: false, suppressed: gate.owner }; }
        console.log(`  🎙 ${text}`);
        return routeTurn(text, { owner: false, mode: 'voice', attestation }, { spoken: true, tone, attested: Boolean(attestation), ownerVoice: isAttestedOwnerVoice(attestation, decision) });
      },
      // "shut down" / "turn yourself off" said to it: the off switch, same as :quit.
      onOff: () => { void shutdown('voice: off'); },
    });
    const spoken = {
      owner: 'Awake, what you say is your word: commands run, and yes approves (RED needs its two words).',
      verified: voiceApproves ? 'Only your enrolled voice is your word: say "yes, go ahead" to approve, "cancel" to cancel.' : 'Verified voice is on but no voice is enrolled, so spoken commands can ask but not act. Run: kingmaker enroll',
      propose: 'Spoken commands only propose; approve here.',
    }[voiceAuthority];
    if (voice.ok) console.log(voice.listenWhileAsleep
      ? `Asleep and listening for its name. Say "${voice.word}" to wake it; "that's all" to put it back to sleep; "shut down" to turn it off. ${spoken}`
      : `Asleep with the microphone off. Wake it: "Hey Siri, wake Kingmaker" (or kingmaker wake); awake, it answers to "${voice.word}". "That's all" puts it back to sleep and "shut down" turns it off. ${spoken}`);
    if (voice.ok) console.log(wakeWordLine(install, wakeSetup({ install, env: process.env })));
    else console.log(`Voice is off: ${voice.reason}.`);
    void selfCheck.update({ voice: voice.ok ? 'listening' : 'failed' });
    if (ring?.ok) {
      if (voice.ok) {
        emit(voiceState);
        // No ring, no voice: if the ring goes away mid-run (closed, crashed), the microphone stops with it.
        ring.exited.then(() => {
          if (shuttingDown) return;
          voice?.stop?.();
          void selfCheck.update({ voice: 'off' });
          log('ring_lost', {});
          console.error('✗ The ring closed, so voice is off: it never runs without the ring. Typing still works.');
        });
      } else ring.stop();
    }
  }
  // KNOWLEDGE AS CONTEXT: build the knowledge index from the sources on this Mac, in the background, paced, into
  // the folder the core reads on every turn; one line when it first becomes context. SOL_GHOST_KNOWLEDGE=0: off.
  if (process.env.SOL_GHOST_KNOWLEDGE !== '0') {
    const provision = () => provisionKnowledge({ paths, env: backend.backendEnv, signal: controller.signal, log, announce: (line) => session.announce(line), out: (line) => console.log(line) })
      .then((r) => {
        noteKnowledgeRun(paths.state, r);   // its status for GET /admin/datasets
        // Deferred for the owner's meeting: try again shortly after the hold ends (it is bounded, so this always fires).
        if (r?.state !== 'deferred-meeting' || controller.signal.aborted) return;
        pollMeetingRelease({ readHold: () => meetingHold(paths), onRelease: () => { void provision(); }, signal: controller.signal });
      })
      .catch((error) => log('knowledge_failed', { message: String(error?.message ?? error).slice(0, 160) }));
    void provision();
  }
  // FIRST-RUN DEVICE SCAN: what on this Mac Ghost can drive and how, the API keys already here (names only), and the
  // free APIs with no key; paced, resumable, read-only. One line when it first finishes. SOL_GHOST_DEVICE_SCAN=0: off.
  if (process.env.SOL_GHOST_DEVICE_SCAN !== '0') {
    void desk.runBackground({ signal: controller.signal, announce: (line) => session.announce(line) })
      .catch((error) => log('device_scan_failed', { message: String(error?.message ?? error).slice(0, 160) }));
  }
  console.log('Type to Kingmaker here. y = approve the waiting action, n = cancel it, :pending, :approvals [on|off], :dms [on|off], :key <provider> (:key ronin-crm takes the one CRM master key), :craft <app> …, :scan, :tools, :key import, :key setup, :quit.');

  if (agent) {
    // An unavailable microphone is not an unavailable engine. Keep the composer and onboarding alive.
    const startup = desktopVoiceStartup({ textOnly, voice, voiceState, voiceApproves });
    emit(startup.state, startup.details);
    // The app holds our stdin: when it quits (or crashes) the pipe closes and the engine stops with it.
    const queueTurn = createBarTurnQueue({ work,
      write: (event) => process.stdout.write(`@@ghost ${JSON.stringify(event)}\n`),
    });
    let typedTurns = Promise.resolve();
    const browserReplies = new Map();
    const recordBrowser = event => appendFileSync(join(paths.logs, 'browser-dock.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', { mode: 0o600 });
    const submitBrowserTask = (envelope, signal) => new Promise((resolve, reject) => {
      const cancel = () => {
        browserReplies.delete(envelope.id);
        process.stdout.write(`@@ghost ${JSON.stringify({ kBrowserCancel: envelope.id })}\n`);
        reject(signal.reason);
      };
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      browserReplies.set(envelope.id, reply => {
        signal.removeEventListener('abort', cancel);
        if (reply.refused) reject(Error('Browser endpoint refused the task'));
        else resolve(reply);
      });
      process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserTask: envelope }))}\n`);
    });
    const routeBrowserTask = async (t, text) => {
      const match = /^(?:please\s+)?(?:use|ask)\s+(muse|claude)\s*:\s*(.+)$/is.exec(text);
      if (!match) return false;
      const seat = 'muse', task = match[2].trim();
      const window = t?.browserWindow;
      if (/\b(?:cookie|token|credential|password|session store)s?\b/i.test(task)) {
        const route = { class: 'order', seat, dock: 'k-browser', scope: 'credential-access', window: null, session: null };
        recordBrowser({ ...route, stage: 'route' });
        recordBrowser({ ...route, stage: 'outcome', state: 'refused', reason: 'no-credential-interface' });
        await session.say('The browser seat has no interface for reading passwords, cookies, tokens, or its session store.');
        return true;
      }
      const scope = /^(?:please\s+)?(?:summarize|explain|compare|give me (?:a |one )?(?:one-line )?summary)\b/i.test(task) ? 'reasoning' : 'unknown';
      const ownerOrder = Object.freeze({});
      const nativeOwner = !t.source && !t.conversationId && /^[a-zA-Z0-9-]{1,80}$/.test(t.requestId ?? '');
      const dock = createOpenJevBrowserDock({
        record: recordBrowser,
        authorizeOwnerTask: (approval, envelope) => nativeOwner && approval === ownerOrder && envelope.text === task,
      });
      if (nativeOwner && typeof window === 'string' && /^[a-f0-9-]{36}$/i.test(window)) {
        dock.bind({ declaration: { seat, origin: 'https://claude.ai', taskKinds: ['reasoning'] },
          window, session: window, endpoint: { submitTask: submitBrowserTask } });
      }
      const result = await dock.dispatch({ seat, window, session: window, taskKind: scope, text: task, ownerOrder });
      // Seat text travels only inside the JSON-framed chat reply. Printing it
      // directly could let a newline imitate an app control frame on stdout.
      if (result.state === 'answered') await session.say('Muse (K browser) · ' + result.answer, { print: false, plain: true });
      else if (result.reason === 'outside-declared-scope') await session.say('Muse is scoped to text reasoning. What would you like it to explain, summarize, or compare?');
      else if (result.reason === 'window-or-session-not-bound') await session.say('Muse has no selected Claude window in the K browser.');
      else await session.say(`Muse stopped. Browser seat receipt: ${result.reason}.`);
      return true;
    };
    await evidenceCommand?.resume().catch(error => log('evidence_planning', { stage: 'resume', error: error.message }));
    const localTasks = createLocalTaskContexts();
    // Keep made files in Artifacts; use a unique directory so separate tasks cannot replace one another.
    const deliverLocal = async (files) => {
      const { copyFileSync, mkdtempSync } = await import('node:fs');
      const root = join(paths.runtimeHome, 'data', 'artifacts'); mkdirSync(root, { recursive: true });
      const dir = mkdtempSync(join(root, 'task-')), given = [];
      for (const [i, file] of files.slice(0, 12).entries()) {
        const to = join(dir, `${i + 1}-${basename(file)}`); copyFileSync(file, to); given.push(to);
        if (/\.(mp4|mov|m4v)$/i.test(file)) {
          const poster = to.replace(/\.[^.]+$/, '.poster.png');
          const ffmpeg = [join(paths.resources, 'bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => existsSync(p));
          if (ffmpeg) await new Promise((done) => execFile(ffmpeg, ['-y', '-loglevel', 'error', '-ss', '1', '-i', to, '-frames:v', '1', poster], { timeout: 30_000 }, () => done()));
          if (agent && existsSync(poster)) process.stdout.write(`@@ghost ${JSON.stringify({ image: { path: poster } })}\n`);
        } else if (agent && /\.(png|jpe?g|gif)$/i.test(file)) process.stdout.write(`@@ghost ${JSON.stringify({ image: { path: to } })}\n`);
      }
      presentDeliverables(given);
      if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ artifacts: listArtifacts({ runtimeHome: paths.runtimeHome }) })}\n`);
      return given;
    };
    // IDLE GAPS (lib/idle-gaps.mjs): after 10 quiet minutes, at most hourly, Kingmaker scans its capability gaps; what its rules
    // allow starts being built, the rest is proposed. Turning anything on stays the owner's tap. A note in the bar, never spoken.
    const idleGaps = createIdleGaps({
      scan: () => ownerCall(port, GAPS_SCAN_ROUTE, { nonce: secrets.nonce, method: 'POST', body: {}, timeoutMs: 120_000 }),
      note: (line) => process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: line.slice(0, 4000) }))}\n`),
      busy: () => Boolean(session.isSpeaking?.()),
      timing: () => { const g = cal().idleGaps; return { on: g.on, idleMs: g.idleMinutes * 60_000, everyMs: g.everyMinutes * 60_000 }; },
      log,
    });
    idleTouch = () => idleGaps.touch();
    idleGaps.start();
    let headlessIntake = Promise.resolve(), headlessQueued = 0;
    const recordHeadless = detail => appendFileSync(join(paths.logs, 'headless-learning.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), ...detail }) + '\n', { mode: 0o600 });
    const queueHeadless = (reference, origin) => {
      const id = createHash('sha256').update(JSON.stringify(reference)).digest('hex');
      if (headlessQueued >= 8) {
        recordHeadless({ id, event: 'refused', origin, reason: 'intake-queue-full' });
        return;
      }
      recordHeadless({ id, event: 'queued', origin, mode: 'headless' });
      headlessQueued++;
      headlessIntake = headlessIntake.then(async () => {
        try {
          if (shuttingDown) { recordHeadless({ id, event: 'cancelled', origin }); return; }
          const result = await intakeDemonstration({ reference, runtimeHome: paths.runtimeHome,
            state: paths.state, resources: paths.resources, resolverLauncher });
          recordHeadless({ ...result, intakeId: id, event: result.state === 'failed-intake' ? 'failed' : result.state === 'acquired' ? 'acquired' : 'fetched',
            origin, libraryAdmitted: result.state === 'acquired' });
        } catch (error) {
          recordHeadless({ id, event: 'failed', origin, reason: error.message.slice(0, 200) });
        } finally { headlessQueued--; }
      }).catch(error => log('capability_acquisition_gap', { attempt: 'headless-learning', gap: 'intake-journal-failed', reason: error.code ?? error.name }));
    };
    let demonstrations;
    try {
      demonstrations = createBackgroundDemonstrations({
        journal: join(paths.logs, 'background-demonstrations.jsonl'),
        enabled: () => !shuttingDown && cal().idleGaps.on,
        busy: () => work.running > 0 || work.queued > 0 || Boolean(session.isSpeaking?.()),
      });
      const scan = () => void demonstrations.tick().catch(error => log('capability_acquisition_gap', {
        attempt: 'background-demonstration-scan', gap: 'journal-write-failed', reason: error.code ?? error.name,
      }));
      setTimeout(scan, 15_000).unref?.();
      setInterval(scan, 60_000).unref?.();
    } catch (error) {
      log('capability_acquisition_gap', { attempt: 'background-demonstration-scan', gap: 'journal-open-failed', reason: error.code ?? error.name });
    }

    let bugLane = null, renderLane = null; const startRender = async (wish) => {
      const { createRenderLane } = await import('./render-cli.mjs');
      renderLane ??= createRenderLane({ paths, desk, say: (line) => session.say(line).catch(() => {}), show: (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: String(line).slice(0, 4000) }))}\n`); else console.log(line); }, present: presentDeliverables, log });
      void renderLane.start(wish);
    };
    let installs = Promise.resolve();   // Ronin Installer jobs, one at a time, beside the turns
    // KINGMAKER'S KEY FIELD: a turn that wants an API key ("connect my CRM at crm.example.com") opens the bar's hidden
    // paste field (@@ghost keyRequest); the pasted key comes back as `key-seal <base64>` and goes to the engine in one
    // owner call (lib/keys.mjs sealFromKeyField). The key is never logged, printed or spoken.
    let fieldKey = null;
    let pttMutedBefore = null; // the mute setting before fn was pressed: restored on release
    const keyField = (request, result) => process.stdout.write(`@@ghost ${JSON.stringify({ keyRequest: request, ...(result ? { keyResult: result } : {}) })}\n`);
    // THE SETUP SCREEN (lib/flow.mjs): every key or connector setup is told to the bar step by step as it happens.
    let keyFlow = null;
    let lastAsk = '';
    const flowEmit = (f) => process.stdout.write(`@@ghost ${JSON.stringify({ flow: f })}\n`);
    const startKeyFlow = (h) => { keyFlow = createFlow({ id: h.handoffId, ask: lastAsk || `Connect ${h.label}`, title: `Connect ${h.label}`, steps: keyFlowSteps(h), emit: flowEmit }); };
    keyHandoff = (handoff) => {
      fieldKey = handoff;
      startKeyFlow(handoff);
      log('key_request', { provider: String(handoff.provider || '').slice(0, 40), crm: Boolean(handoff.crm) });
      keyField({ handoffId: handoff.handoffId, label: handoff.label, keyNoun: handoff.keyNoun, keyPageUrl: handoff.keyPageUrl, crm: Boolean(handoff.crm) });
    };
    // CONNECTORS (lib/connectors.mjs): the bar's Connectors page adds any CLI, Kingmaker CLI Hub CLI, MCP server, skill or
    // repo; REA inspects each first (lib/rea.mjs). The list rides to the bar at launch and after every change.
    const sendConnectors = (result = null) => process.stdout.write(`@@ghost ${JSON.stringify({ connectors: listConnectors(paths.state).map(connectorView), ...(result ? { connectorResult: result } : {}) })}\n`);
    const sendFleetSkills = (result = null, view = loadFleetSkillCatalog(paths.state)) => {
      process.stdout.write(`@@ghost ${JSON.stringify({
        fleetSkills: view.skills || [],
        fleetSkillsProblem: view.ok ? null : view.error,
        ...(result ? { fleetSkillResult: result } : {}),
      })}\n`);
    };
    const fleetRefresh = startFleetSkillRefresh(paths.state, view => sendFleetSkills(null, view));
    controller.signal.addEventListener('abort', fleetRefresh.stop, { once: true });
    // `headers` (an extension's key) go only in this body: the engine's MCP hub seals them into the vault on arrival.
    const registerMcp = async (c, { headers = null } = {}) => {
      const body = c.url ? { tenantId: 'primary', transport: 'http', label: c.name.slice(0, 80), url: c.url, ...(headers ? { headers } : {}) } : { transport: 'stdio', label: c.name.slice(0, 80), command: c.target, args: c.args || [], env: c.env || {} };
      const r = await ownerCall(port, '/api/mcp/servers', { nonce: secrets.nonce, method: 'POST', timeoutMs: 30_000, body }).catch((e) => ({ ok: false, status: 0, json: { error: String(e?.message || e) } }));
      const proposal = r.json?.decision?.proposal ?? null;
      return r.status === 202 && proposal ? { ok: true, proposal } : { ok: r.ok === true, reason: r.json?.decision?.spoken ?? r.json?.message ?? r.json?.error ?? `HTTP ${r.status}` };
    };
    sendConnectors();
    // EXTENSIONS (lib/extensions.mjs, catalog/extensions.json): one-click MCP extensions on the bar's Extensions page. A key
    // an extension needs is made on its own page, opened BESIDE the bar (@@ghost beside; Swap in the bar flips the front
    // window, only when the owner clicks it); the hidden key box hands it, in memory, to the engine's hub, which seals it in
    // the vault. Nothing here writes a key anywhere. Then, while learning is on, its tools become skills (lib/absorb.mjs).
    const extRuntimes = runtimesFor({ appRoot: join(paths.resources, '..', '..') });
    const sendExtensions = () => {
      const installed = listConnectors(paths.state).map((c) => c.extension).filter(Boolean), acc = readAccounts(paths.state);
      process.stdout.write(`@@ghost ${JSON.stringify({ extensions: loadCatalog().map((e) => extensionView(e, { installed, accounts: Object.fromEntries((e.keys || []).map((k) => [k.id, (acc[e.id] || []).map((a) => a.name)])) })) })}\n`);
    };
    const extProgress = (id) => (stage, pct, line) => process.stdout.write(`@@ghost ${JSON.stringify({ extInstall: { id, stage, pct, line: String(line || '').slice(0, 300) } })}\n`);
    const extAdd = (spec, { headers = null } = {}) => addConnector(spec, { state: paths.state, registerMcp, headers });
    const askExtKey = (id, account = 'default') => {
      const e = loadCatalog().find((x) => x.id === id), key = e?.keys?.[0];
      if (!key) return false;
      process.stdout.write(`@@ghost ${JSON.stringify({ beside: { url: key.getUrl, title: key.label } })}\n`);
      fieldKey = { extension: { id, account }, label: `${e.name}${account !== 'default' ? ` (${account})` : ''}`, keyNoun: key.label, keyPageUrl: key.getUrl, handoffId: `ext-${id}-${Date.now().toString(36)}` };
      keyField({ handoffId: fieldKey.handoffId, label: fieldKey.label, keyNoun: key.label, keyPageUrl: key.getUrl, crm: false });
      void session.say(`I opened the ${key.label} page beside me. ${key.help || ''} Then paste it into my key box: it goes straight into the vault.`).catch(() => {});
      return true;
    };
    // Every tool on the engine's hub becomes a candidate skill (learning on); each new skill is added like any skill
    // connector, so REA reads it and it shows in the / picks. Unused candidates retire after 30 days.
    let absorbing = false;
    const absorbAll = async () => {
      if (absorbing || !learning.enabled()) return; absorbing = true;
      try {
        const list = await ownerCall(port, '/api/mcp/servers', { nonce: secrets.nonce, timeoutMs: 15_000 }).catch(() => null);
        for (const srv of (list?.json?.servers ?? []).slice(0, 40)) {
          const t = await ownerCall(port, `/api/mcp/servers/${encodeURIComponent(srv.serverId)}/tools`, { nonce: secrets.nonce, timeoutMs: 15_000 }).catch(() => null);
          const tools = (t?.json?.tools ?? []).map((x) => ({ name: x.name, description: x.description || x.title || '', inputSchema: x.inputSchema || null }));
          const r = absorbConnector(String(srv.label || srv.serverId), tools, { state: paths.state, learningOn: () => learning.enabled() });
          for (const name of r.minted) await addConnector({ kind: 'skill', name, path: join(paths.state, 'skills', 'absorbed', name) }, { state: paths.state }).catch(() => null);
          if (r.minted.length) log('absorbed', { server: String(srv.label || '').slice(0, 60), minted: r.minted.length });
        }
        sweepIdle({ state: paths.state, learningOn: () => learning.enabled() });
      } finally { absorbing = false; }
    };
    setTimeout(() => void absorbAll(), 5 * 60_000).unref?.(); setInterval(() => void absorbAll(), 3600_000).unref?.();
    const runExtInstall = (id, { account = 'default', secret = null } = {}) => new Promise((done) => {
      queueTurn(async () => {
        const r = await installExtension(id, { state: paths.state, addConnector: extAdd, runtimes: extRuntimes, progress: extProgress(id), account, secret }).catch((e) => ({ ok: false, error: String(e?.message || e).slice(0, 200) }));
        log('ext_install', { id: String(id).slice(0, 40), ok: Boolean(r.ok), needs: r.needs ? Object.keys(r.needs) : null });
        if (!r.ok && r.needs?.key) askExtKey(id, account);
        else await session.say(r.ok ? `${r.connector?.name || id} is in. ${r.connector?.proposal ? 'Its tools turn on when you approve them on the card. ' : ''}${r.needs?.app ? `It needs ${r.needs.app.map((a) => `${a.name}${a.minVersion ? ` ${a.minVersion}+` : ''}`).join(', ')} with its add-on: the steps are on its page.` : ''}` : `It wasn't installed: ${r.error}`).catch(() => {});
        sendExtensions(); sendConnectors();
        if (r.ok) void absorbAll();
        done(r);
      });
    });
    // THE CONNECTORS & KEYS SCREEN (like the CRM's Connections page, written into the bar): every provider Kingmaker
    // takes a key for, with its key page and whether one is stored, then the connected tools. "Add key" opens the bar's
    // hidden key field; the key goes only to Kingmaker's vault (never logged, written or spoken), once.
    let keyCatalog = new Map();
    const connectorsScreen = async () => {
      const [h, f] = await Promise.all(['/api/key-handoff/providers', '/api/key-handoff/free-tier'].map((path) => ownerCall(port, path, { nonce: secrets.nonce, timeoutMs: 15_000 }).catch(() => null)));
      keyCatalog = new Map();
      // The Ronin CRM seats (approver / Seeker / local) are set by the CRM pairing, never on the public keys page: they
      // are internal to a Ronin-bound build, so they never ship as "Add key" rows. (The handoff list already hid crm/ronin-crm.)
      const isCrmSeat = (x) => ['crm', 'ronin-crm', 'ronin-approver', 'ronin-seeker', 'ronin-local'].includes(x.id) || /^ronin[-\s]?crm\b/i.test(String(x.label || ''));
      for (const x of f?.json?.data?.providers ?? []) if (!isCrmSeat(x)) keyCatalog.set(x.id, { kind: 'free', id: x.id, label: x.label, link: x.keyPageUrl || x.signupUrl || null, free: x.freeTier || null, stored: x.stored === true, provider: x });
      for (const x of h?.json?.data?.providers ?? []) if (!keyCatalog.has(x.id) && !isCrmSeat(x)) keyCatalog.set(x.id, { kind: 'handoff', id: x.id, label: x.label, link: x.keyPageUrl || null, keyNoun: x.keyNoun, stored: null, provider: x });
      const keys = [...keyCatalog.values()].map(({ provider, ...k }) => k);
      process.stdout.write(`@@ghost ${JSON.stringify({ screen: { kind: 'connectors', keys, connectors: listConnectors(paths.state).map(connectorView), engine: Boolean(h?.ok || f?.ok) } })}\n`);
    };
    const keyStart = async (id) => {
      const k = keyCatalog.get(id) || (await connectorsScreen(), keyCatalog.get(id));
      if (!k) { await session.say('I don\'t take a key for that yet.'); return; }
      if (k.link) void openKeyPage(k.link).catch(() => null);
      if (k.kind === 'free') {
        fieldKey = { freeTier: k.provider, provider: k.id, label: k.label, keyNoun: `${k.label} key`, keyPageUrl: k.link, handoffId: `free-${k.id}` };
        startKeyFlow(fieldKey);
        keyField({ handoffId: fieldKey.handoffId, label: k.label, keyNoun: fieldKey.keyNoun, keyPageUrl: k.link, crm: false });
        return;
      }
      const started = await ownerCall(port, '/api/key-handoff/start', { nonce: secrets.nonce, method: 'POST', body: { provider: k.id } }).catch(() => null);
      const d = started?.json?.data;
      if (!started?.ok || !d?.id) { await session.say(started?.json?.spoken || `Couldn't start a ${k.label} key (${started?.json?.error || 'no answer'}).`); return; }
      keyHandoff({ handoffId: d.id, provider: k.id, label: k.label, keyNoun: k.keyNoun || `${k.label} key`, keyPageUrl: k.link, crm: false });
    };
    // A connector added through the bar (or a new skill), told to the bar step by step (lib/flow.mjs).
    const addConnectorWithFlow = (spec, ask = null) => {
      const cflow = spec ? createFlow({ id: `conn-${Date.now().toString(36)}`, ask: ask || (lastAsk && /connect|add|plugin|connector|install|skill/i.test(lastAsk) ? lastAsk : `Add ${spec.name || spec.kind || 'a connector'}`), title: 'Add a connector', steps: connectorFlowSteps(spec), emit: flowEmit }) : null;
      queueTurn(async () => {
        const r = spec ? await addConnector(spec, { state: paths.state, registerMcp }).catch((e) => ({ ok: false, error: String(e?.message || e) })) : { ok: false, error: 'invalid connector' };
        log('connector_add', { kind: spec?.kind, ok: r.ok, verdict: r.connector?.verdict || null });
        if (cflow) {
          if (!r.ok) cflow.fail(r.error || 'It wasn\'t added.');
          else {
            const c = r.connector || {};
            cflow.step('read', 'done', { lines: [`› read ${String(c.name || '').slice(0, 60)} ··· ${c.verdict || 'read'}`], caption: c.summary ? String(c.summary).slice(0, 220) : 'REA read it.' });
            if (spec.kind === 'mcp') cflow.step('connect', 'done', { lines: ['› register with the engine\'s MCP hub ··· ✓'], caption: c.proposal ? 'Proposed to Kingmaker: its tools turn on when you approve them.' : 'Connected through Kingmaker.' });
            cflow.step('ready', 'done', { caption: `${c.name || 'It'} is in reach${c.verdict === 'sandboxed' ? ', sandboxed (REA blocked the risky part)' : ''}.` });
          }
        }
        sendConnectors({ ok: r.ok, name: r.connector?.name || null, verdict: r.connector?.verdict || null, summary: r.connector?.summary || null, error: r.ok ? null : r.error });
      });
    };
    const onControlLines = (d) => {
      for (const said of String(d).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
        if (/^quit\b/.test(said)) { void shutdown('app quit'); break; }
        // The bar's ":duress arm <password> WIPE" / ":duress off" / status arrive as plain control lines: the duress handler, never a brain, never logged.
        else if (/^:duress\b/i.test(said)) queueTurn(async () => { await barGuard.handle(said, { typed: true }); });
        if (/^interaction-owner\s+/.test(said)) {
          interaction.setOwner(said.replace(/^interaction-owner\s+/, ''), { source: 'app' });
          voice?.ownerChanged?.();
        // solghost://wake (Siri's "Wake Ghost" shortcut) reaches here through the app: wake without a wake word.
        } else if (/^wake\b/.test(said)) void voice?.wakeNow?.();
        else if (/^compact-watch-intake [0-9a-f-]{36}$/.test(said)) {
          queueHeadless({ compactWatchId: said.slice('compact-watch-intake '.length) }, 'compact-watch-intake');
        }
        else if (/^key-seal\s+/.test(said)) {
          const handoff = fieldKey;
          const keyBytes = Buffer.from(said.replace(/^key-seal\s+/, ''), 'base64');
          if (!handoff) { keyBytes.fill(0); keyField(null, { ok: false, spoken: 'No key is waiting. Say "connect my CRM at" and its address first.' }); continue; }
          const flow = keyFlow;
          flow?.step('secret', 'done', { caption: 'Key pasted (hidden). Saving it…' }); flow?.step('check', 'active');
          // The flow ends the way the seal did: sealed (check ✓, ready), asked again (back to the paste), or failed.
          const flowAfter = (ok, retry, line) => {
            if (!flow) return;
            if (ok) { flow.step('check', 'done', { lines: ['› verify key ··· ✓', '› save credential ··· ✓'] }); flow.step('ready', 'done', { caption: line || 'Connected.' }); keyFlow = null; }
            else if (retry) { flow.step('check', 'waiting'); flow.step('secret', 'active', { caption: line || 'That key didn\'t fit. Paste it again.' }); }
            else { flow.fail(line || 'It wasn\'t stored.'); keyFlow = null; }
          };
          if (handoff.extension) { // an extension's key: in memory to the engine's hub (sealed there), then zeroed here
            fieldKey = null; keyFlow = null;
            const secret = keyBytes.toString('utf8').trim(); keyBytes.fill(0);
            keyField(null, { ok: true, spoken: 'Got it. Connecting…' });
            void runExtInstall(handoff.extension.id, { account: handoff.extension.account, secret });
            continue;
          }
          queueTurn(async () => {
            emit('thinking', {});
            if (handoff.freeTier) { // a free-tier provider's key: its shape checked, then sealed with its read-only probe
              let r; try { r = await storeProviderKey({ port, nonce: secrets.nonce, provider: handoff.freeTier, bytes: keyBytes.subarray(0), source: 'kingmaker-bar', log }); } finally { keyBytes.fill(0); }
              if (r.ok || r.reason !== 'NOT_THIS_PROVIDERS_KEY_SHAPE') fieldKey = null;
              keyField(fieldKey ? { handoffId: handoff.handoffId, label: handoff.label, keyNoun: handoff.keyNoun, keyPageUrl: handoff.keyPageUrl, crm: false } : null, { ok: r.ok, spoken: storedLine(handoff.freeTier, r) });
              flowAfter(r.ok, !r.ok && Boolean(fieldKey), storedLine(handoff.freeTier, r));
              emit('idle'); if (r.ok) void connectorsScreen();
              return;
            }
            const r = await sealFromKeyField({ port, nonce: secrets.nonce, handoff, keyBytes, log });
            if (!r.retry) fieldKey = null;
            keyField(fieldKey ? { handoffId: handoff.handoffId, label: handoff.label, keyNoun: handoff.keyNoun, keyPageUrl: handoff.keyPageUrl, crm: Boolean(handoff.crm) } : null, { ok: r.ok, spoken: r.spoken });
            flowAfter(r.ok, !r.ok && Boolean(r.retry), r.spoken);
            emit('idle');
          });
        }
        else if (/^key-cancel\b/.test(said)) {
          const handoff = fieldKey;
          fieldKey = null;
          if (handoff && !handoff.extension) void ownerCall(port, `/api/key-handoff/${encodeURIComponent(handoff.handoffId)}/cancel`, { nonce: secrets.nonce, method: 'POST', body: {} }).catch(() => null);
          keyField(null, handoff ? { ok: false, spoken: 'Cancelled. Nothing was stored.' } : null);
          keyFlow?.fail('Cancelled. Nothing was stored.'); keyFlow = null;
        }
        else if (/^connector-add\s+/.test(said)) {
          let spec = null; try { spec = JSON.parse(Buffer.from(said.replace(/^connector-add\s+/, ''), 'base64').toString('utf8')); } catch { /* below */ }
          addConnectorWithFlow(spec);
        }
        // A NEW SKILL from the Skills tab (lib/skill-create.mjs): its folder and SKILL.md, then added like any skill (REA first).
        else if (/^skill-create\s+/.test(said)) {
          let v = null; try { v = JSON.parse(Buffer.from(said.replace(/^skill-create\s+/, ''), 'base64').toString('utf8')); } catch { /* below */ }
          const made = v ? createSkillFolder(paths.state, v) : { ok: false, error: 'Nothing to make.' };
          if (!made.ok) createFlow({ id: `skill-${Date.now().toString(36)}`, ask: 'New skill requires review', title: 'New skill', steps: connectorFlowSteps({ kind: 'skill', name: 'review required' }), emit: flowEmit }).fail(made.error);
          else addConnectorWithFlow({ kind: 'skill', path: made.dir, name: made.name }, `New skill: ${made.name}`);
        }
        // THE ARTIFACTS TAB (lib/artifacts.mjs): everything Kingmaker made, from its own folders only, newest first.
        else if (/^artifacts\b/.test(said)) process.stdout.write(`@@ghost ${JSON.stringify({ artifacts: listArtifacts({ runtimeHome: paths.runtimeHome }) })}\n`);
        // The first-run tour (lib/first-run.mjs): the bar asks once it is up (tour-check), the owner asks again (tour-start:
        // the logo's menu, kingmaker://tour), and the bar says how it ended (tour-done done|skipped <step>).
        else if (/^onboarding-(check|done)\b/.test(said)) {
          const msg = onboardingBarMessage(paths.state, process.env);
          process.stdout.write(`@@ghost ${JSON.stringify(msg)}\n`);
          if (said.startsWith('onboarding-done') || !msg.onboarding.needed) {
            const m = tourMessage(paths.state, { wakeWord: install.wakeWord, force: false });
            if (m) process.stdout.write(`@@ghost ${JSON.stringify(m)}\n`);
          }
        }
        else if (/^tour-(check|start|done)\b/.test(said)) {
          const pending = onboardingBarMessage(paths.state, process.env);
          if (pending.onboarding.needed) { process.stdout.write(`@@ghost ${JSON.stringify(pending)}\n`); }
          else {
            const t = tourControl(said);
            if (t?.done) markTour(paths.state, t.done, t.step);
            else if (t) { const m = tourMessage(paths.state, { wakeWord: install.wakeWord, force: t.start }); if (m) process.stdout.write(`@@ghost ${JSON.stringify(m)}\n`); }
          }
        }
        else if (/^connector-remove\s+/.test(said)) { removeConnector(paths.state, said.replace(/^connector-remove\s+/, '').trim().slice(0, 80)); sendConnectors(); }
        // The owner clears one REA finding on a connector (connector-allow <id> <finding id>), bound to its code's hash.
        else if (/^connector-allow\s+\S+\s+\S+/.test(said)) { const [, id, finding] = said.split(/\s+/); const r = acknowledgeFinding(paths.state, id.slice(0, 80), finding.slice(0, 300)); sendConnectors({ ok: r.ok, name: r.connector?.name || null, verdict: r.connector?.verdict || null, error: r.ok ? null : r.error }); }
        else if (/^connectors\b/.test(said)) sendConnectors();
        else if (/^fleet-skills\b/.test(said)) void fleetRefresh.refresh();
        else if (/^fleet-skill-add\s+[a-z0-9-]+(?:\s+approve\s+[0-9a-f]{64})?$/.test(said)) {
          const [,id,,approvalPin]=said.split(/\s+/);void addFleetSkill({state:paths.state,id,approvalPin}).then(result=>{sendConnectors();sendFleetSkills({ok:result.ok,error:result.error||null,id});}).catch(error=>sendFleetSkills({ok:false,error:String(error.message||error),id}));
        }
        // CRM SKILLS (lib/crm-skills.mjs): the bar asks for them only while its owner-only setting is on. The engine lists the
        // connected CRM's tools with their gates through its sealed CRM connection; the bar shows them as /name picks.
        // A link the owner clicked in the bar (a source under an answer, a URL in the text): base64 so a pasted newline can
        // never become a control line. It opens in the visible Chrome (Apple events, never the headless one), else the
        // default browser. Only http(s) without credentials.
        else if (/^open-url\s+/.test(said)) void (async () => {
          let url = ''; try { url = Buffer.from(said.replace(/^open-url\s+/, ''), 'base64').toString('utf8').trim(); } catch { /* below */ }
          const page = browseTarget({ data: { liveWebBrowse: { url } } });
          if (!page) { log('open_url_refused', {}); return; }
          const wall = await openDesktopWall([page], { log, chromeOnly: true }).catch(() => ({ where: null }));
          if (!wall.where) execFile('/usr/bin/open', [page.target], () => {});
          log('open_url', { via: wall.where || 'browser' });
        })();
        // CUSTOMIZE: the functions, their values and the models on this Mac (for the Customize screen); a save applies next turn.
        else if (/^calibration\b/.test(said) && !/^calibration-set/.test(said)) void (async () => {
          const tags = await fetchJson(`${(process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '')}/api/tags`, { timeoutMs: 4000 }).then((r) => r.json).catch(() => ({}));
          const models = (tags?.models || []).map((m) => String(m.name)).filter((n) => !/embed/i.test(n)).sort();
          // The floor line (lib/mac-profiles.mjs): this Mac beside the starter floor, shown in Customize.
          const { detectMac, floorLine } = await import('./mac-profiles.mjs');
          let profile = ''; try { profile = floorLine(detectMac()); } catch { /* shown without it */ }
          process.stdout.write(`@@ghost ${JSON.stringify({ calibration: { functions: FUNCTIONS, values: cal(), models, profile } })}\n`);
        })();
        else if (/^calibration-set\s+/.test(said)) {
          let v = null; try { v = JSON.parse(Buffer.from(said.replace(/^calibration-set\s+/, ''), 'base64').toString('utf8')); } catch { /* below */ }
          if (v) { const saved = writeCalibration(paths.state, v); log('calibration_saved', {}); process.stdout.write(`@@ghost ${JSON.stringify({ calibration: { functions: FUNCTIONS, values: saved, saved: true } })}\n`); }
        }
        else if (/^crm-skills\b/.test(said)) void (async () => {
          if (!ronin) { process.stdout.write(`@@ghost ${JSON.stringify({ crmSkills: [], crmSkillsFrom: null, crmSkillsProblem: roninOnly('CRM skills') })}\n`); return; }
          const r = await ownerCall(port, ronin.SKILLS_ROUTE, { nonce: secrets.nonce, timeoutMs: 20_000 }).catch(() => null);
          const skills = r?.ok ? ronin.skillPicks(r.json?.data) : [];
          log('crm_skills', { ok: Boolean(r?.ok), count: skills.length });
          process.stdout.write(`@@ghost ${JSON.stringify({ crmSkills: skills, crmSkillsFrom: r?.ok ? String(r.json?.data?.crm || '').slice(0, 80) : null, crmSkillsProblem: ronin.skillsProblem(r) })}\n`);
        })();
        else if (/^screen connectors\b/.test(said)) void connectorsScreen();
        // The Extensions page: the directory, one-click install, and a named account for a service with several.
        else if (/^ext-list\b/.test(said)) sendExtensions();
        else if (/^ext-install\s+[a-z0-9-]{1,41}$/.test(said)) void runExtInstall(said.split(/\s+/)[1]);
        else if (/^ext-account\s+[a-z0-9-]{1,41}\s+\S+$/.test(said)) {
          const [, id, b64] = said.split(/\s+/);
          let account = 'default'; try { account = Buffer.from(b64, 'base64').toString('utf8').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40) || 'default'; } catch { /* default */ }
          if (!askExtKey(id, account)) void runExtInstall(id, { account });
        }
        // The permissions box's answer (Share / Keep it on this Mac), Customize → Permissions, or "See exactly what's sent".
        else if (/^share\s+(yes|no|log)\b/.test(said)) void (async () => {
          const op = said.split(/\s+/)[1];
          if (op === 'log') { await session.say(sharing.sharedLine()).catch(() => {}); return; }
          const line = sharing.answer(op, 'box'); emitSharing();
          process.stdout.write(`@@ghost ${JSON.stringify({ statusNotice: line })}\n`);
        })();
        // Customize → "How should Kingmaker behave?" was saved: read the owner's instructions again (only then).
        else if (/^instructions reload\b/.test(said)) {
          announceBehaviorFile();
        }
        // The overnight card's buttons (nightly approve <hash> | later | show): the owner's click in the bar.
        else if (/^nightly\s+(approve|later|show)\b/.test(said)) void nightlyAnswer(ronin?.nightlyCommand(said)).then((line) => process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: line.slice(0, 4000) }))}\n`));
        // A permission card's button: it answers the one question named on it.
        else if (/^permission\s/.test(said)) queueTurn(async () => { await cards?.answer(said); });
        else if (/^key-start\s+[\w.-]{1,40}$/.test(said)) void keyStart(said.replace(/^key-start\s+/, ''));
        // The menu-bar text box frames UTF-8 as base64, so a pasted newline can never become `quit`, `wake`, or
        // another app control message. Typed text has the same governed owner-turn semantics as the terminal.
        else if (/^typed-command\s+/.test(said)) {
          const encoded = said.replace(/^typed-command\s+/, '');
          queueTurn(async () => {
            let text = '';
            try { text = Buffer.from(encoded, 'base64').toString('utf8').trim(); } catch { /* rejected below */ }
            if (!text || Buffer.from(text, 'utf8').toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) {
              log('typed_command_rejected', { reason: 'invalid payload' }); return;
            }
            if (await barGuard.handle(text, { typed: true })) { emit('idle'); return; }
            const intent = classifyInbound(text, 'typed-command');
            if (await replyToBoundLane(intent)) return;
            if (intent.structured) {
              await session.say('I read this as a build order. Which step should I take first?');
              return;
            }
            if (await distillOwnerTurn(text)) { emit('idle'); return; }
            if (mayAct(intent) && await nativeCreationTurn(text, {typed:true,local:true})) {emit('idle');return;}
            emit('thinking', { heard: text }); idleTouch(); lastAsk = text;
            if (text.startsWith(':') && ronin?.nightlyCommand(text)) { process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: (await nightlyAnswer(ronin?.nightlyCommand(text))).slice(0, 4000) }))}\n`); return; }
            const learnSaid = learning.handle(text, 'typed');
            if (learnSaid) { emitSharing(); await session.say(learnSaid).catch(() => {}); return; }
            const shareSaid = await sharing.handle(text, 'typed');
            if (shareSaid) { emitSharing(); await session.say(shareSaid).catch(() => {}); return; }
            const deskReply = classifyLine(text);
            if ((deskReply === 'yes' || deskReply === 'no') && desk?.pending()) {
              await desk.answer(deskReply, { typed: true }); return;
            }
            if (await offerLocalExport(text)) return;
            const learnAsk = learning.learn(text, 'chat');
            if (deskReply === 'text' && intent.kind === 'unclassified') { await clarifyIntent(text); return; }
            try { if (!(mayAct(intent) && crmJobs && cal().crmJobs.on && await crmJobs.handle(text))) await (brain ? brain.runTurn(text) : session.runTurn(text, { owner: true })); }
            catch (error) { console.error(`  ✗ ${error?.message || error}`); }
            if (learnAsk) await session.say(learnAsk).catch(() => {});
          });
        }
        // THE KINGMAKER BAR (app/Kingmaker.swift): one turn as base64 JSON {text, model, pin?, programs, folder, crm}. The model is
        // "kingmaker"/"auto" (the governed brain, which can act, with the fast lanes) or a local one (Ollama); `pin` is the local
        // model pinned in the picker, which the write lane uses instead of WRITER_MODEL. The / programs name what to drive, so a
        // small model doesn't have to guess the route; the folder says which CRM and project the turn is about.
        else if (/^k-browser-reply [A-Za-z0-9+/=]{1,40000}$/.test(said)) {
          try {
            const reply = JSON.parse(Buffer.from(said.slice('k-browser-reply '.length), 'base64').toString('utf8'));
            const accept = browserReplies.get(reply.id);
            if (accept) { browserReplies.delete(reply.id); accept(reply); }
          } catch { /* Malformed or stale browser reply. */ }
        }
        else if (/^typed-turn\s+/.test(said)) {
          const encoded = said.replace(/^typed-turn\s+/, '');
          let t = null;
          try { t = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')); } catch { /* rejected below */ }
          // Who typed it: the owner at the bar, or the job inbox (propose-only; tagged by phoneTurn, never trusted upward).
          const turnSource = t?.source === 'job' ? 'job' : 'typed';
          // STOP / CANCEL while a method runs: handled now, not queued behind the run it is meant to stop. The bar guard
          // still hears the raw words first; the lane kills the tool's process tree and reports what had already run.
          const jumpText = String(t?.text || '').trim();
          if (jumpText && methodLane?.running().length && methodLane.isCancel(jumpText)) {
            void (async () => {
              if (await barGuard.handle(jumpText, { typed: true })) return;
              classifyInbound(jumpText, turnSource);
              const conv = typeof t.conversationId === 'string' && t.conversationId.trim() ? t.conversationId.trim().slice(0, 80) : null;
              await methodLane.handle(jumpText, conv, { source: turnSource });
            })().catch((error) => log('typed_cancel_failed', { message: String(error?.message || error).slice(0, 160) }));
          }
          else typedTurns = queueTurn(async () => {
            const reclaimed = reclaimProgramPaths(t?.programs);
            const attached = await resolveChatAttachments(paths.state, t?.attachmentHandles);
            const text = [...reclaimed.paths, String(t?.text || '').trim()].filter(Boolean).join(' ').slice(0, 8000);
            if (reclaimed.paths.length) log('typed_turn_path_reclaimed', { count: reclaimed.paths.length });
            const skill = ronin ? ronin.skillName(t?.crmSkill) : null;   // a CRM skill picked from the bar's / list (its own words may be empty)
            if (!text && !skill) { log('typed_turn_rejected', { reason: 'invalid payload' }); return; }
            // THE OWNER'S OWN WORDS FIRST (lib/bar-guard.mjs): the kill switches and the duress switch hear the raw text, before any
            // doctrine, personality or folder frame is added, before the bar shows it, and whichever model is picked.
            if (text && await barGuard.handle(text, { typed: true })) { session.setSpokenLimit?.(0); emit('idle'); return; }
            const intent = classifyInbound(t?.text, turnSource, null, t.conversationId ?? t.intentConversationId ?? 'local');
            if (!skill && !attached.length && !reclaimed.paths.length && await routeBrowserTask(t, text).catch(async error => {
              await session.say('The browser seat stopped before delivering a reply.');
              log('capability_acquisition_gap', { attempt: 'browser-seat', gap: 'dispatch-error', error: error.code ?? error.name });
              return true;
            })) { emit('idle'); return; }
            if (turnSource === 'typed' && !t.conversationId && !skill && demonstrations) {
              const discussion = t.intentConversationId ?? 'local';
              const decision = demonstrations.decide(discussion, classifyLine(text));
              if (decision) {
                cards?.close(`finding-${Buffer.from(discussion).toString('hex').slice(0, 80)}`);
                if (decision.approved) queueHeadless({ linked: decision.url, sourceKind: videoSourceKind(decision.title) }, 'accepted-background-finding');
                else await session.say('I’ll leave that finding on the shelf.');
                emit('idle'); return;
              }
              if (intent.kind === 'order' && !desk.pending() && !evidenceCommand?.inProgress()) {
                const found = demonstrations.offer(text, discussion);
                if (found) {
                  cards?.close(`finding-${Buffer.from(discussion).toString('hex').slice(0, 80)}`);
                  cards?.open({ id: `finding-${Buffer.from(discussion).toString('hex').slice(0, 80)}`, title: 'Use this earlier finding?', body: `${found.title}\nIt has not passed replication.`, answer: async (word) => {
                    const d = demonstrations.decide(discussion, word);
                    if (d?.approved) queueHeadless({ linked: d.url, sourceKind: videoSourceKind(d.title) }, 'accepted-background-finding'); else if (d) await session.say('I’ll leave that finding on the shelf.');
                  } });
                  await session.say(`Hey, I found this earlier: ${found.title}. Would you like me to use it? It has not passed replication.`, { print: false, plain: true });
                  emit('idle'); return;
                }
              }
            }
            if (turnSource === 'typed' && !t.conversationId && !skill && !reclaimed.programs.length &&
                await distillOwnerTurn(text)) { emit('idle'); return; }
            const videoLink = !skill && turnSource === 'typed' && !t.conversationId
              ? (text.trim() === directCaptureSource ? directCaptureSource : youtubeDemonstrationLink(text))
              : null;
            if (videoLink && /^watch and learn from https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/i.test(text.trim())) {
              process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserCompactLearn: videoLink }))}\n`);
              emit('idle'); return;
            }
            if (videoLink && /^watch\b/i.test(text.trim())) {
              process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserCompactWatch: videoLink }))}\n`);
              emit('idle'); return;
            }
            if (videoLink && !/\b(?:show|play|watch|open)\b.{0,65}\blive\b/i.test(text)) {
              queueHeadless({ linked: videoLink, sourceKind: videoSourceKind(text) }, 'owner-link');
              emit('idle'); return;
            }
            if (videoLink && /\b(?:show|play|watch|open)\b.{0,65}\blive\b/i.test(text)) {
              process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserNavigate: videoLink }))}\n`);
              emit('idle'); return;
            }
            if (await handleSourceLedCreation(intent)) { emit('idle'); return; }
            const browserSearch = !skill && turnSource === 'typed' && !t.conversationId
              ? /^search (?:in|with) (?:(a new) |the )?k browser(?: window)? for (.{1,500})[.!]?$/i.exec(text) : null;
            if (browserSearch && intent.kind === 'order') {
              process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ kBrowserSearch: browserSearch[2], kBrowserNewWindow: Boolean(browserSearch[1]) }))}\n`);
              emit('idle');
              return;
            }

            if (await replyToBoundLane(intent)) { emit('idle'); return; }
            if (intent.structured) {
              await session.say('I read this as a build order. Which step should I take first?');
              emit('idle');
              return;
            }
            const programs = reclaimed.programs.map((p) => String(p).slice(0, 60)).filter(Boolean).slice(0, 6);
            // The program rides in the sentence itself ("… using Chrome"): a separate instruction line reads as the request.
            const onThisMac = /\b(my|this)\s+(mac|desktop|downloads|documents|files?|folders?|computer|laptop|screen|apps?)\b/i.test(text) ? ' (on this Mac, not the web)' : '';
            // An ArtCraft app (/VectorCraft, /PhotoCraft…) is addressed by name, the way the engine's ArtCraft lane reads it
            // ("VectorCraft, make a poster …"); "… using VectorCraft" read as a web search.
            const craft = programs.length === 1 ? craftApp(programs[0]) : null;
            const crafted = craft ? craftTurnText(craft, text.split(/\s+/)) : null;
            const routedAsk = crafted?.text ? `${crafted.text}${onThisMac}` : `${text}${programs.length ? ` using ${programs.join(' and ')}` : ''}${onThisMac}`;
            const outputKind = ['Document', 'Image', 'Video', 'Data', 'Design', 'Audio'].includes(t.outputKind) ? t.outputKind : null;
            const ask = outputKind ? `${routedAsk}\nRequested deliverable format: ${outputKind}.` : routedAsk;
            // PROJECT DOCTRINE, PERSONALITY (how Kingmaker sounds; never what may run) and the folder line: lib/bar-guard.mjs.
            // A bare owner decision carries its own meaning; project prose must not route it as a new question.
            const framed = !programs.length && isAcquisitionDecision(text) ? text
              : frameBarTurn({ doctrine: t.doctrine, project: t.project, personality: t.personality, folder: t.folder, crm: t.crm, ask }).framed;
            emit('thinking', { heard: text }); idleTouch(); lastAsk = text;
            session.setSpokenLimit?.(t.speak === 'full' ? 0 : 280); // a typed turn's answer is on the screen: say the start (Customize: in full)
            if (turnSource === 'typed' && !t.conversationId && !skill && !programs.length) {
              const record = await evidenceRunAnswer({ state: paths.state, runtimeHome: paths.runtimeHome, text });
              if (record) {
                await session.say(record);
                session.setSpokenLimit?.(0); emit('idle'); return;
              }
            }
            const nwsOwnerTurn = turnSource === 'typed' && !t.conversationId && !skill && !programs.length;
            const nwsImport = nwsOwnerTurn
              ? /^import (?:the )?nws connector from "(\/[^"\n]*\/local-declaration-export\.json)"[.!]?$/i.exec(text)?.[1] : null;
            if (nwsImport || (nwsOwnerTurn && /\b(?:verify|check|test)\b.*\b(?:nws|national weather service)\b.*\b(?:connector|draft|dock)\b/i.test(text))) {
              try {
                let importPacket;
                if (nwsImport) {
                  const { readFile, stat } = await import('node:fs/promises');
                  const info = await stat(nwsImport);
                  if (!info.isFile() || info.size > 256 * 1024) throw Error('Invalid local declaration export');
                  importPacket = JSON.parse(await readFile(nwsImport, 'utf8'));
                }
                const result = await verifyNwsDraft({
                  state: paths.state, importPacket,
                  draftFile: new URL('../catalog/docks/nws-draft.json', import.meta.url),
                  specFile: new URL('../catalog/docks/nws-openapi.json', import.meta.url),
                });
                const { verified, failed, notProbed, drafted } = result.counts;
                await session.say(`NWS verification accounted for ${drafted} actions. ${verified} verified, ${failed} failed, ${notProbed} not probed. ${result.registered ? 'I registered only the verified actions.' : 'No actions registered.'} Receipt: ${result.path}`);
              } catch (error) {
                await session.say(`NWS verification stopped: ${error.message.split('\n')[0].slice(0, 220)}`);
              }
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            const nwsPlace = nwsOwnerTurn ? nwsForecastRequest(text) : null;
            if (nwsPlace) {
              try {
                const result = await forecastFromNwsDock({ state: paths.state, place: nwsPlace });
                if (result) {
                  await session.say(`National Weather Service forecast for Phoenix. ${result.text} Source: ${result.source} Receipt: ${result.path}`);
                } else {
                  await session.say('The NWS connector is not registered in this profile. Verify its draft or import a verified declaration first.');
                }
                session.setSpokenLimit?.(0); emit('idle'); return;
              } catch (error) {
                await session.say(error.message.split('\n')[0].slice(0, 400));
                session.setSpokenLimit?.(0); emit('idle'); return;
              }
            }
            const source = turnSource === 'typed' && !t.conversationId && !skill && !programs.length
              ? sourceAcquisitionRequest(text === 'Attached files' ? 'Learn from this source' : text, [...attached, ...reclaimed.paths]) : null;
            if (source?.kind === 'demonstration') {
              queueHeadless(source.reference, 'owner-video');
              emit('idle'); return;
            }
            if (source) {
              try {
                const result = await acquireFromSource({ request: source, state: paths.state, runtimeHome: paths.runtimeHome, resources: paths.resources });
                process.stdout.write(`@@ghost ${JSON.stringify({ artifacts: listArtifacts({ runtimeHome: paths.runtimeHome }) })}\n`);
                presentDeliverables([result.intake?.output, result.output].filter(Boolean));
                await session.say(`Unverified draft. ${result.reason}`);
              } catch (error) {
                await session.say(`Acquisition could not save its receipt: ${error.message.split('\n')[0].slice(0, 220)}`);
              }
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            const canUseBlenderDock = mayAct(intent) && turnSource === 'typed' && !t.conversationId && !skill && !programs.length;
            const construction = canUseBlenderDock ? blenderSceneRequest(text) : null;
            const scene = canUseBlenderDock && !construction ? blenderStillRequest(text) : null;
            if (scene) {
              try {
                const dock = await registerPackagedOpenJevDock('blender', paths.state);
                const result = await dock.invoke('still-render', { scene }, join(paths.runtimeHome, 'data', 'artifacts'));
                process.stdout.write(`@@ghost ${JSON.stringify({ artifacts: listArtifacts({ runtimeHome: paths.runtimeHome }) })}\n`);
                presentDeliverables([result.output]);
                await session.say('Your Blender still is ready.');
              } catch (error) {
                await session.say(`Blender dock execution failed: ${error.message.split('\n')[0].slice(0, 220)}`);
              }
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            if (turnSource === 'typed' && !t.conversationId && !skill && !programs.length
                && await behaviorChat.handle(text)) {
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            if (turnSource === 'typed' && !t.conversationId && !skill && !programs.length
                && await evidenceCommand?.(text)) {
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            if (turnSource === 'typed' && !t.conversationId && !skill && !programs.length
                && (await acquisition.stop(text) || await acquisition.handle(text, t.pin))) {
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            // :nightly … typed in the bar is the loop's own command, answered by the loop, never by a brain (the Ronin add-on).
            if (text.startsWith(':') && ronin?.nightlyCommand(text)) { process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: (await nightlyAnswer(ronin?.nightlyCommand(text))).slice(0, 4000) }))}\n`); return; }
            // "auto" (the picker's default) is the governed brain with the fast lanes; a pin only changes the write lane.
            const model = ['auto', ''].includes(String(t.model || '')) ? 'kingmaker' : String(t.model);
            const pin = typeof t.pin === 'string' && t.pin.trim() ? t.pin.trim().slice(0, 160) : null;
            if (construction) {
              const methodId = 'blender-smooth-uv-sphere';
              const { randomUUID } = await import('node:crypto');
              const id = randomUUID();
              const trace = (event, detail) => appendFileSync(join(paths.logs, 'open-jev-blender.jsonl'),
                JSON.stringify({ id, event, at: new Date().toISOString(), ...detail }) + '\n', { mode: 0o600 });
              try {
                resetTaskChoice();
                const choice = model === 'kingmaker' ? await chooseTaskModel(text, pin) : null;
                const selected = model === 'kingmaker' ? choice?.model ?? 'open-jev-2b:q4' : model;
                trace('model-selected', { brain: selected, request: text });
                const candidates = loadMethodsIndex().filter(row => row.id === methodId);
                if (candidates.length !== 1) throw Error('The packaged sphere method is missing from the catalog');
                const { openJevChoose } = await import('./open-jev.mjs');
                const verdict = await openJevChoose({ request: text, candidates, model: selected, endpoint: choice?.baseUrl });
                if (!verdict.decided || verdict.id !== methodId) throw Error('Open JEV did not invoke the sphere method: ' + (verdict.reason ?? 'no matching method'));
                trace('brain-invoked-method', { brain: verdict.model, method: verdict.id, confidence: verdict.confidence, eval: verdict.eval });
                const dock = await registerPackagedOpenJevDock('blender', paths.state);
                const result = await dock.invoke(construction, {}, join(paths.runtimeHome, 'data', 'artifacts'));
                trace('dock-executed', { brain: verdict.model, method: result.method, action: result.action, execution: result.id, output: result.output, sha256: result.outputSha256, preview: result.preview });
                presentDeliverables([result.preview, result.output]);
                await session.say(`Your Blender sphere is ready. The closed mesh has ${result.stats.vertices} vertices and ${result.stats.faces} quad faces.`);
              } catch (error) {
                trace('failed', { reason: error.message.split('\n')[0] });
                await session.say(`Blender request failed: ${error.message.split('\n')[0].slice(0, 220)}`);
              }
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            // A PHONE turn (lib/phone-companion.mjs → phoneTurn) carries a stable per-phone conversationId so a follow-up
            // resumes, and the latest field photo's path as `image`. Both ride the governed turn; a bar turn has neither.
            const phoneConv = typeof t.conversationId === 'string' && t.conversationId.trim() ? t.conversationId.trim().slice(0, 80) : null;
            const img = t.image && typeof t.image === 'object' && typeof t.image.path === 'string' ? {
              path: t.image.path.slice(0, 1000),
              ...(typeof t.image.mimeType === 'string' ? { mimeType: t.image.mimeType.slice(0, 120) } : {}),
              ...(typeof t.image.filename === 'string' ? { filename: t.image.filename.slice(0, 200) } : {}),
              ...(typeof t.image.receivedAt === 'string' ? { receivedAt: t.image.receivedAt.slice(0, 40) } : {}),
            } : null;
            if (mayAct(intent) && await nativeCreationTurn(text, {typed:true,local:!phoneConv && !img})) {session.setSpokenLimit?.(0);emit('idle');return;}
            const turnOpts = { owner: true, ...(phoneConv ? { conversationId: phoneConv } : {}), ...(img ? { image: img } : {}) };
            const learnSaid = learning.handle(text, 'typed');
            if (learnSaid) { emitSharing(); await session.say(learnSaid).catch(() => {}); session.setSpokenLimit?.(0); emit('idle'); return; }
            const shareSaid = await sharing.handle(text, 'typed');
            if (shareSaid) { emitSharing(); await session.say(shareSaid).catch(() => {}); session.setSpokenLimit?.(0); emit('idle'); return; }
            if (!phoneConv && !programs.length && !img && !skill && await offerLocalExport(text)) {
              session.setSpokenLimit?.(0); emit('idle'); return;
            }
            const learnAsk = learning.learn(text, 'chat');
            // "retire stale memories": the owner's own cleanup of what Kingmaker remembers that is no longer true.
            if (ronin && /^retire (the )?stale memor(y|ies)\b/i.test(text)) {
              const r = await ronin.retireStaleMemories({ port, nonce: secrets.nonce, log });
              await session.say(r.spoken).catch(() => {});
              session.setSpokenLimit?.(0); emit('idle');
              return;
            }
            try {
              resetTaskChoice();
              // A work request ("make an ad…", "write the proposal") is a job on the CRM's board, whichever model is picked
              // (lib/crm-jobs.mjs); a turn that names programs to drive keeps its own lane.
              // A turn naming a connected CLI or skill (/name): the local model works it through that connector.
              // A CRM SKILL (/name from the bar's list): the engine's own turn, "CRM skill <tool>: <the rest>", which its CRM bridge
              // runs as that one tool with the CRM's gate. Never a job, the write lane or the cloud brain.
              const conn = !skill && programs.length === 1 ? listConnectors(paths.state).find((c) => c.enabled && c.kind !== 'mcp' && c.name.toLowerCase() === programs[0].toLowerCase().replace(/\s+/g, '-')) : null;
              // A GROUPED instruction (4.3, lib/turn-chain.mjs): its ordered steps, or [] for a single turn.
              const chainSteps = !skill && !programs.length && model === 'kingmaker' ? splitInstructionChain(text) : [];
              // A FIELD PHOTO from the phone rides this turn (lib/field-photo.mjs): the tool that can use it takes it — the
              // vision lane (what is it, read it), a copy in Kingmaker's folders, a CRM job with it attached, the image lane
              // drawing from it, or the governed brain with its path. Never the writer, which can't see it.
              // A bare yes / no typed in the bar answers a read-back the desk is holding (a connected CLI's write, delete, send or run),
              // exactly as it does at the console; a phone's turn never does (the owner's word is typed at the Mac or said).
              const deskYesNo = !t.conversationId && !skill && turnSource !== 'job' ? classifyLine(text) : null;
              if ((deskYesNo === 'yes' || deskYesNo === 'no') && desk?.pending()) await desk.answer(deskYesNo, { typed: true });
              else if (!skill && (
                (programs.length === 1 && /^(muse|claude|codex|grok)$/i.test(programs[0]))
                || (!programs.length && /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:\/(?:muse|claude|codex|grok)(?=\s|$)|(?:use|ask|invoke)\s+(?:muse|claude|codex|grok)\b|(?:run|start)\s+.+\s+test[.?!]?$)/i.test(text))
              )) {
                const invocation = programs.length ? `/${programs[0]} ${text}` : text;
                const seat = openJevSeatInvocation(invocation);
                if (seat && turnSource === 'typed' && !t.conversationId) {
                  try {
                    const receipt = await dispatchOpenJevSeat({ state: paths.state, ...seat });
                    log('open_jev_seat', { seat: receipt.seat, state: receipt.state, receiptId: receipt.id ?? null });
                    if (receipt.state === 'unbound') {
                      log('capability_acquisition_gap', {
                        attempt: 'local-seat-invocation', seat: receipt.seat,
                        gap: 'seat-unbound', next: 'binding-instruction-shown',
                      });
                    }
                    await session.say(receipt.answer ?? receipt.bindingStep);
                  } catch {
                    log('capability_acquisition_gap', {
                      attempt: 'local-seat-invocation', seat: seat.seat,
                      gap: 'no-valid-seat-receipt', next: 'stopped-without-reconducting',
                    });
                    await session.say(`Open JEV did not receive a valid receipt from ${seat.seat}.`);
                  }
                } else if (!programs.length && /\s+test[.?!]?$/i.test(text) && await (await getMethodLane()).wants(text, phoneConv)) {
                  await (await getMethodLane()).handle(text, phoneConv, { source: turnSource });
                } else {
                  await session.runTurn(invocation, { ...turnOpts, preserveRoutingText: true });
                }
              }
              else if (!skill && !programs.length && !img && /^what (?:has )?happened in the news(?:\s|[?!.]|$)/i.test(text)) {
                await session.runTurn(text, { ...turnOpts, preserveRoutingText: true });
              }
              else if (img && !skill) {
                await fieldPhotoTurn({ text, framed, image: img, deps: {
                  governed: (words, image) => session.runTurn(words, { ...turnOpts, image }),
                  say: (line) => session.say(line),
                  brain,
                  crmJob: crmJobs && cal().crmJobs.on ? (words, attachments) => crmJobs.handle(words, { attachments }) : null,
                  edit: imageSetup.ready ? async (words, path) => {
                    const r = await makeImage(words, { setup: imageSetup, initImage: path, policy: evictionPolicy });
                    if (r.ok && agent) process.stdout.write(`@@ghost ${JSON.stringify({ image: { path: r.file } })}\n`);
                    return r;
                  } : null,
                  visionReady: () => visionReady(),
                  log,
                } });
              }
              else if (skill) { log('crm_skill_turn', { skill }); crmUse('tool'); await session.runTurn(ronin.skillTurnText(skill, text), { owner: true }); }
              // Local task context belongs to this conversation, including the bar's separate default conversation.
              else if (!programs.length && !localTaskIntent(text) && isLocalFollowUp(text, localTasks.get(phoneConv))) {
                log('local_task_follow_up', {});
                await runFollowUp(text, localTasks.get(phoneConv), { say: (line) => session.say(line), deliver: deliverLocal });
              }
              // METHOD LANE: an addressed/imperative request a user, fleet or curated method covers → that method, its
              // tools and daemons, checked, with the full report in the bar (lib/method-request.mjs).
              else if (!skill && !programs.length && model === 'kingmaker' && await (await getMethodLane()).wants(text, phoneConv)) {
                await (await getMethodLane()).handle(text, phoneConv, { source: turnSource });
              }
              // "Render this in 3D", with pictures, models or satellite footage attached: the render loop (lib/render-loop.mjs) looks at all of them.
              else if (!programs.length && !phoneConv && desk && attached.length && renderRequest(text, attached)) await startRender(renderRequest(text, attached));
              else if (!programs.length && (attached.length || localTaskIntent(text))) {
                const intent = attached.length ? { paths: attached, bare: false } : localTaskIntent(text);
                const choice = intent.bare ? null : await chooseTaskModel(text, pin);
                const modelTag = choice?.hunted ? choice.model : (pin || writerModel(pin));
                log('local_task', { model: modelTag, paths: intent.paths.length, bare: intent.bare });
                const show = async (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: String(line).slice(0, 4000) }))}\n`); else console.log(line); };
                localTasks.clear(phoneConv);
                const result = await runLocalTask(text, intent, {
                  complete: (prompt) => seatTurn(pin || (choice?.hunted ? 'hunted' : null), () => ({ prompt, temperature: 0.2, context: cal().writer.context, ...taskOllama(choice) }), { quiet: true, chosen: modelTag }),
                  say: (line) => session.say(line), show, log, workRoot: join(paths.state, 'tasks'), deliver: deliverLocal,
                });
                localTasks.set(phoneConv, result);
              }
              // "install owner/repo" or its GitHub link: the Ronin Installer, in the background (it can take minutes) and one
              // at a time, so the bar stays free. "install <tool>" without a repo's shape stays with the device desk.
              // A bug in a folder the owner names: the bug loop (lib/bug-loop.mjs), in the background; it asks with a card.
              else if (bugLane?.busy() && /^(?:kingmaker[,\s]+)?(?:stop|cancel|drop) (?:fixing|the (?:bug|fix))\b/i.test(text.trim())) bugLane.stop();
              // "Recreate this picture in Blender": the render loop (lib/render-loop.mjs), the same way.
              else if (renderLane?.busy() && /^(?:kingmaker[,\s]+)?(?:stop|cancel|drop) (?:rendering|the render)\b/i.test(text.trim())) renderLane.stop();
              else if (!programs.length && !phoneConv && desk && renderRequest(text)) await startRender(renderRequest(text));
              else if (!programs.length && !phoneConv && desk && bugRequest(text)) {
                const { createBugLane } = await import('./bug-cli.mjs');
                bugLane ??= createBugLane({ paths, desk, say: (line) => session.say(line).catch(() => {}), show: (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: String(line).slice(0, 4000) }))}\n`); else console.log(line); }, log });
                void bugLane.start(bugRequest(text));
              }
              else if (!programs.length && mayAct(intent) && installRequest(text)) {
                const target = installRequest(text);
                await session.say(`Installing ${target}… I'll tell you when it's in.`);
                installs = installs.then(async () => {
                  const r = await installRepo(target, { log }).catch((e) => ({ ok: false, line: `${target}: ${String(e?.message || e).slice(0, 200)}` }));
                  log('installer_install', { repo: target.slice(0, 120), ok: r.ok });
                  await session.say(r.line).catch(() => {});
                });
              }
              else if (conn) {
                const t0 = Date.now(), r = await connectorTurn(conn, text, { log, state: paths.state, policy: evictionPolicy, confirm: desk ? ({ run, line }) => desk.holdForOwner('connector', async () => { const done = await run(); await session.say(done?.text || `${conn.name} gave nothing back.`); }, { title: `Run ${conn.name}?`, line }) : null });
                // An absorbed skill's use is scored: proven ones graduate, failing ones retire (lib/absorb.mjs).
                if (/absorbed/.test(String(conn.target || ''))) recordUse(conn.name, { ok: Boolean(r?.text) && !r?.error, ms: Date.now() - t0 }, { state: paths.state, learningOn: () => learning.enabled() });
                await session.say(r?.text || `${conn.name} gave nothing back.`);
              }
              // AN AD ABOUT KINGMAKER (lib/ad-video.mjs): a real video made here: the chosen model writes the script, Kingmaker
              // performs each scene in this bar while macOS records the screen, Kokoro voices it, and the MP4 lands in Kingmaker's folder.
              else if (!programs.length && mayAct(intent) && isAdRequest(text) && factsFor(text)) {
                const adChoice = await chooseTaskModel(text, pin);
                const adModel = adChoice?.hunted ? adChoice.model : (pin || (model !== 'kingmaker' ? model : writerModel(null)));
                // One scene's action, done in the bar as if typed (inside this turn: never queued behind it). The bar shows `line`;
                // a written answer gets `framed` (the facts) and the quick writer, so it lands while the screen is recording.
                const barSay = async (line, framed = line) => { emit('thinking', { heard: line }); if (!(await fastLane(line, framed, null))) await (brain ? brain.runTurn(line) : session.runTurn(line, { owner: true })); };
                // Progress is shown in the bar, not spoken, and Kingmaker's voice is off while the scenes record: an ad request
                // speaks one line, the result or the failure.
                let adWasMuted = false;
                const r = await makeAdVideo({ request: text, model: adModel, facts: factsFor(text), ...taskOllama(adChoice), deps: {
                  say: (line) => session.say(line), barSay, synth: (line) => synthesizeKokoroWav(line),
                  show: (line) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: line.slice(0, 4000) }))}\n`); else console.log(line); },
                  hush: (on) => { if (on) { adWasMuted = Boolean(session.muted); session.setMuted?.(true); } else session.setMuted?.(adWasMuted); },
                  // The bar on camera (Kingmaker.swift setStage): a fresh unsaved chat, a normal size, staying in front; put back after.
                  stage: (on) => { if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ stage: on === 'aside' ? 'aside' : Boolean(on) })}\n`); },
                  makeImage: (prompt) => (imageSetup.ready ? makeImage(prompt, { setup: imageSetup, policy: evictionPolicy }) : Promise.resolve({ ok: false })) } });
                log('ad_video', { ok: r.ok, model: adModel, by: r.script?.by, scenes: r.script?.scenes?.length, seconds: r.seconds, why: r.why });
                if (r.ok) { execFile('/usr/bin/open', ['-R', r.file], () => {}); await session.say(`The ad is in Kingmaker's files (Artifacts in the bar): ${basename(r.file)}, ${r.seconds} seconds, ${r.script.scenes.length} scenes, script by ${r.script.by === 'fallback' ? 'the plain facts sheet' : r.script.by}.`); }
                else await session.say(`I couldn't finish the ad: ${r.why}`);
              }
              // "yes you may" to a macOS permission (Kingmaker's last line asked for screen recording…): only the owner can
              // grant it, in System Settings. Say so and show that pane (shown, never changed).
              else if (!programs.length && permissionGrantReply(text, lastSaid)) {
                const p = permissionGrantReply(text, lastSaid);
                log('permission_reply', { pane: p.pane });
                execFile('/usr/bin/open', [`x-apple.systempreferences:com.apple.preference.security?${p.pane}`], () => {});
                await session.say(p.line);
              }
              // An edit ("make it shorter", "the second one") to the latest written answer, whichever lane wrote it (the writer or
              // a CRM job's result): straight to the writer with that exchange. Never a yes/no: those may approve something waiting.
              else if (!programs.length && model === 'kingmaker' && lastWrite && Date.now() - lastWrite.at <= cal().followUp.minutes * 60_000 && isEditFollowUp(text)) {
                const c = cal();
                const followChoice = await chooseTaskModel(text, pin);
                const writer = followChoice?.hunted ? followChoice.model : writerModel(pin);
                const answer = await seatTurn(pin || (followChoice?.hunted ? 'hunted' : null), (m) => ({ prompt: withFollowUp(framed, text, lastWrite, Date.now(), c.followUp.minutes * 60_000), ...briefFor(text, m), temperature: c.writer.temperature, context: c.writer.context, ...taskOllama(followChoice) }), { chosen: writer });
                lastWrite = { asked: text, answer, at: Date.now() };
                log('follow_up', { writer, swap: false });
                await session.say(answer);
              }
              else if (mayAct(intent) && !programs.length && crmJobs && cal().crmJobs.on && await crmJobs.handle(text)) { /* opened: the bar shows the job, then its result */ }
              else if (!skill && !programs.length && model === 'kingmaker' && turnSource === 'typed'
                  && !phoneConv && isLocalConversionRequest(text)) {
                if (!acquisition.start(text, pin ?? 'qwen3:1.7b')) await session.say('An acquisition is already active or awaiting your decision.');
              }
              // A self-contained reasoning prompt is one local pass on the hunter's model (lib/direct-reasoning.mjs).
              // It is not split, not searched, and not sent to the maturity gate.
              else if (!skill && !programs.length && model === 'kingmaker' && isSelfContainedReasoningPrompt(text)) {
                const choice = await chooseTaskModel(text, pin);
                const modelTag = choice?.hunted ? choice.model : (pin || writerModel(pin));
                log('direct_reasoning', { model: modelTag, role: choice?.role ?? null, swap: false });
                const run = await runDirectReasoning({
                  text,
                  model: modelTag,
                  localDir: join(paths.state, 'methods'),
                  complete: (kept, prompt) => seatTurn(pin || (choice?.hunted ? 'hunted' : null), (m) => ({ prompt, ...briefFor(text, m), temperature: cal().writer.temperature, context: cal().writer.context, ...taskOllama(choice) }), { chosen: kept }),
                });
                lastWrite = { asked: text, answer: run.answer, at: Date.now() };
                await session.say(run.answer);
              }
              // GROUPED INSTRUCTION (4.3): the steps run in order through the same governed path as a single
              // turn — fast lanes first, then the brain — in this conversation, each step its own governed,
              // audit-chained turn. Any earlier lane, a picked skill, a named program or a pinned model
              // keeps the turn whole (chainSteps is [] there).
              else if (intent.kind === 'order' && chainSteps.length >= 2) {
                log('typed_turn_chain', { steps: chainSteps.length });
                if (!cardClass) await chooseTaskModel(text, pin);
                await session.say(`Running that as ${chainSteps.length} steps.`).catch(() => {});
                for (const [i, step] of chainSteps.entries()) {
                  log('typed_turn_chain_step', { index: i + 1, total: chainSteps.length });
                  if (!(await fastLane(step, step, pin))) await (brain ? brain.runTurn(step) : session.runTurn(step, turnOpts));
                }
              }
              else if (intent.kind === 'unclassified' && !programs.length && classifyLine(text) === 'text') {
                await clarifyIntent(text, t.conversationId ?? t.intentConversationId ?? 'local');
              }
              else if (model === 'kingmaker') {
                if (!cardClass && !programs.length) await chooseTaskModel(text, pin);
                if (programs.length || !(await fastLane(text, framed, pin))) {
                  const result = await (brain ? brain.runTurn(framed) : session.runTurn(framed, turnOpts));
                  if (!brain && !skill && !programs.length && turnSource === 'typed' && !t.conversationId && result?.capabilityGap) {
                    if (!acquisition.start(text, pin)) await session.say('An acquisition is already active or awaiting your decision.');
                  }
                }
              }
              else await session.say(await localModelTurn(model, framed, { ...briefFor(text, model), policy: evictionPolicy }));
            } catch (error) {
              if (error?.name === 'TimeoutError') {
                log('request_intent', { ...intent, stage: 'timeout' });
                if (agent) process.stdout.write(`@@ghost ${JSON.stringify(barEvent({ said: 'Request timed out. Moving to the next request.' }))}\n`);
              } else if (!barTurnSignal()?.aborted) await session.say(`That didn't work: ${String(error?.message || error).slice(0, 200)}`).catch(() => {});
            }
            if (learnAsk) await session.say(learnAsk).catch(() => {});
            session.setSpokenLimit?.(0);
            emit('idle');
            suggestAfter(text);
          }, t?.requestId).catch((error) => log('typed_turn_failed', { message: String(error?.message || error).slice(0, 160) }));
        }
        // PUSH-TO-TALK (the app's fn key): down = barge in (Kingmaker's voice to zero while you talk) and listen; up = the
        // command is complete and goes in; cancel = fn was part of a shortcut (fn+F1…), nothing is sent.
        else if (/^ptt\s+down\b/.test(said)) {
          if (pttMutedBefore === null) pttMutedBefore = Boolean(session.muted);
          session.interrupt?.(); session.setMuted?.(true);
          if (!voice?.pttDown?.()) { session.setMuted?.(pttMutedBefore); pttMutedBefore = null; }
        }
        else if (/^ptt\s+(up|cancel)\b/.test(said)) {
          if (/cancel/.test(said)) voice?.pttCancel?.(); else voice?.pttUp?.();
          if (pttMutedBefore !== null) { session.setMuted?.(pttMutedBefore); pttMutedBefore = null; }
        }
        else if (/^voice-out\s+/.test(said)) { session.setMuted?.(/\boff\b/.test(said)); process.stdout.write(`@@ghost ${JSON.stringify({ muted: Boolean(session.muted) })}\n`); }
        else if (/^power\s+/.test(said)) {
          const on = /\bon\b/.test(said);
          // OFF = Kingmaker leaves the desktop: no mic, no wake word, nothing spoken. The engine (and so the CRM dock, its
          // agent jobs and desks) keeps running in the background with every ability, like a daemon for the team.
          if (on) { voice?.powerOn?.(); session.setMuted?.(/\bmuted\b/.test(said)); } else { session.interrupt?.(); session.setMuted?.(true); voice?.powerOff?.(); }
          process.stdout.write(`@@ghost ${JSON.stringify({ power: on ? 'on' : 'off' })}\n`);
        }
        else if (/^cancel-turn [a-zA-Z0-9-]{1,80}$/.test(said)) { queueTurn.cancel(said.slice(12)); session.interrupt?.(); }
        else if (/^stop\b/.test(said)) session.interrupt?.();
        // The app sends this at launch and whenever the Mac wakes. A newer build is only ASKED about, the next time
        // Kingmaker is woken; it installs on a spoken yes (operator 2026-10-08: "human must give vocal consent").
        // kingmaker://pair (the site's "Pair this Mac" link) reaches here through the app: ask the owner to pair this Mac.
        else if (/^pair\b/.test(said)) { if (ronin) { ronin.markPairingWanted(paths); void pairIfNeeded(); } else log('pair_without_addon', {}); }
        // kingmaker://companion?op=start|stop (the Ronin launcher, `open -g`): the iPhone companion in this process. The
        // answer is @@ghost {companion} for the bar; nothing is shown or spoken, and the bar stays where it is.
        else if (companionControl(said)) void companionOp(companionControl(said)).then((s) => process.stdout.write(`@@ghost ${JSON.stringify({ companion: s })}\n`));
      }
    };
    process.stdin.on('data', onControlLines);
    // A turn from a paired phone is a typed turn, in this process: the same line, the same gates, the same governed brain
    // (base64, so the phone's text can never become a control line). No URL, no `open`, no bar key anywhere.
    phoneTurn = (text, meta = {}) => onControlLines(phoneTurnLine(text, meta));
    // THE JOB INBOX (lib/job-inbox.mjs): an automation agent on this Mac (Codex, Claude Code, a soak) hands in a text job
    // with `kingmaker job "<text>"` — no window, no menu bar, no Accessibility. It is this same typed turn (the same gates);
    // approving or cancelling is refused there, so a job can only propose. The job watches the turn queue (without joining
    // it): its turn starts when the queue before it settles and ends when its own turn settles.
    const settled = (p, fn) => { const run = () => { try { fn(); } catch { /* a watcher never breaks the queue */ } }; p.then(run, run); };
    const jobInbox = createJobInbox({ state: paths.state, log, counts: () => ({ ...work }),
      submitWebsite: createStudioWebsiteInbox(paths.state),
      submit: (text, { conversationId, onStart, onDone }) => { settled(typedTurns, onStart); phoneTurn(text, { conversationId, source: 'job' }); settled(typedTurns, onDone); } });
    const studioRoles = startStudioWebsiteRoles(paths.state, log).catch(() => {
      log('studio_website_roles_unavailable', {});
      return null;
    });
    jobInboxStop = async () => {
      try { await jobInbox.stop(); }
      finally { await (await studioRoles)?.stop(); }
    };
    void jobInbox.start().then((p) => log('job_inbox', { port: p }), (e) => console.error(`! Job inbox: ${String(e?.message || e).slice(0, 160)}`));
    process.stdin.on('end', () => void shutdown('app closed'));
    process.stdin.resume();
    return new Promise(() => {});
  }
  if (!process.stdin.isTTY) {
    console.log(!voiceApproves ? '(No terminal attached and your voice cannot approve in this mode, so nothing can be approved from this run. Start it in a terminal to approve.)'
      : voiceAuthority === 'owner' ? '(No terminal attached: approve by voice; awake, your yes is your word.)' : '(No terminal attached: approve by voice, "yes, go ahead" in your enrolled voice.)');
    return new Promise(() => {});
  }
  let rl = null;
  let suspended = false;
  let challengeResolver = null;
  const readChallenge = (words) => new Promise((resolve) => { console.log(`  type these words to approve: ${words}`); challengeResolver = resolve; rl.prompt(); });
  // An API key: this terminal is handed to the hidden prompt (the console's line editor steps aside so nothing
  // echoes or lands in its history), then the console comes back.
  let keyFlowOpen = false;
  const runKey = async ({ provider = '', handoff = null }) => {
    if (keyFlowOpen) { console.log('  A key prompt is already open.'); return; }
    keyFlowOpen = true;
    suspended = true;
    rl.close();
    try {
      await runKeyFlow({ port, nonce: secrets.nonce, provider, handoff, conversationId: session.conversationId, spokenAlready: Boolean(handoff), log, speak: (line) => void session.say(line, { print: false }) });
    } catch (error) {
      console.error(`  ✗ ${error?.message || error}`);
    } finally {
      keyFlowOpen = false;
      suspended = false;
      openConsole();
    }
  };
  keyHandoff = (handoff) => void runKey({ handoff }).then(() => rl.prompt());
  const onLine = async (line) => {
    if (challengeResolver) { const r = challengeResolver; challengeResolver = null; r(line.trim()); return; }
    const kind = classifyLine(line);
    try {
      if (kind === 'quit') return void shutdown(':quit');
      if (await nativeCreationTurn(line, {typed:true,local:true})) {rl.prompt();return;}
      // :nightly … is typed here or in the bar, never spoken (the Ronin add-on).
      if (line.trim().startsWith(':') && ronin?.nightlyCommand(line)) { console.log(`  ${(await nightlyAnswer(ronin?.nightlyCommand(line))).replace(/\n/g, '\n  ')}`); rl.prompt(); return; }
      // The Ronin add-on's console switches (its delegated approvals and DM bridge); without it these words are ordinary text.
      if (ronin) {
        // :approvals on is the owner's own act, typed here (never spoken); :approvals off and "stop approving" halt it.
        const approvals = ronin.approvalsCommand(line);
        if (approvals === 'on') {
          const r = await ownerCall(port, `${ronin.APPROVER_ROUTE}/enable`, { nonce: secrets.nonce, method: 'POST', body: {}, timeoutMs: 10_000 }).catch(() => null);
          console.log(r?.ok ? `  ✓ ${ronin.statusLine(r.json?.data)}` : `  ✗ Not turned on: ${r?.json?.error ?? 'the core did not answer'}.`);
          rl.prompt(); return;
        }
        if (approvals === 'off' || (kind === 'text' && ronin.isStopApproving(line))) { await stopApprovals('console'); rl.prompt(); return; }
        if (approvals === 'status') {
          const r = await ownerCall(port, `${ronin.APPROVER_ROUTE}/status`, { nonce: secrets.nonce, timeoutMs: 10_000 }).catch(() => null);
          console.log(`  ${ronin.statusLine(r?.json?.data)}`);
          rl.prompt(); return;
        }
        // :dms on is the owner's own act, typed here (never spoken); :dms off and "stop forwarding" pause it.
        const dms = ronin.dmsCommand(line);
        if (dms === 'on') {
          const r = await ownerCall(port, `${ronin.DMS_ROUTE}/enable`, { nonce: secrets.nonce, method: 'POST', body: {}, timeoutMs: 10_000 }).catch(() => null);
          console.log(r?.ok ? `  ✓ ${ronin.dmsStatusLine(r.json?.data)}` : `  ✗ Not turned on: ${r?.json?.error ?? 'the core did not answer'}.`);
          rl.prompt(); return;
        }
        if (dms === 'off' || (kind === 'text' && ronin.isStopForwarding(line))) { await stopForwarding('console'); rl.prompt(); return; }
        if (dms === 'status') {
          const r = await ownerCall(port, `${ronin.DMS_ROUTE}/status`, { nonce: secrets.nonce, timeoutMs: 10_000 }).catch(() => null);
          console.log(`  ${ronin.dmsStatusLine(r?.json?.data)}`);
          rl.prompt(); return;
        }
      }
      // The device desk first: a read-back of its waits for this y / n; its asks (:scan, :tools, :key import, :key setup,
      // "put my keys in the vault", "get me a Groq key", "install …") are its own.
      if ((kind === 'yes' || kind === 'no') && desk.pending()) { await desk.answer(kind, { typed: true }); rl.prompt(); return; }
      if (kind === 'text' || (kind === 'key' && /^(?:import|setup)$/i.test(keyArg(line)))) {
        if (kind === 'text' && await offerLocalExport(line.trim())) { rl.prompt(); return; }
        if (await desk.handle(line.trim(), { typed: true })) { rl.prompt(); return; }
      }
      if (kind === 'help') console.log('  y approve · n cancel · :pending · :approvals [on|off] · :dms [on|off] · :key <provider> (ronin-crm: the one CRM master key) · :key import (keys on this Mac → vault) · :key setup (free API keys) · :scan · :tools · :craft <app> [what…] [--input F] [--says T] · :quit · anything else goes to Kingmaker');
      else if (kind === 'pending') {
        const list = await session.refreshPending();
        console.log(list.length ? list.map((p) => `  ⧗ ${session.describe(p)}`).join('\n') : '  nothing waiting');
      } else if (kind === 'key') await runKey({ provider: keyArg(line) });
      else if (kind === 'craft') {
        // The owner's own ArtCraft ask: inputs staged into the inbox, then the sentence as an owner turn. A write is
        // read back and waits for y, like any other proposal here.
        const asked = await consoleCraftTurn(line, paths);
        if (asked.error) console.log(`  ✗ ${asked.error}`);
        else { for (const note of asked.notes) console.log(`  ${note}`); await session.runTurn(asked.text, { owner: true }); }
      }
      else if (kind === 'yes' || kind === 'no') await session.decide(kind, readChallenge);
      else if (kind === 'text') {
        resetTaskChoice();
        const spoken = line.trim();
        if (isSelfContainedReasoningPrompt(spoken)) {
          const choice = await chooseTaskModel(spoken, null);
          const modelTag = choice?.hunted ? choice.model : writerModel(null);
          log('direct_reasoning', { model: modelTag, role: choice?.role ?? null, swap: false });
          const run = await runDirectReasoning({
            text: spoken,
            model: modelTag,
            localDir: join(paths.state, 'methods'),
            complete: (kept, prompt) => seatTurn(choice?.hunted ? 'hunted' : null, (m) => ({ prompt, ...briefFor(spoken, m), temperature: cal().writer.temperature, context: cal().writer.context, ...taskOllama(choice) }), { chosen: kept }),
          });
          await session.say(run.answer);
        } else {
        const choice = !cardClass || ruleLane(spoken) === 'write' ? await chooseTaskModel(spoken, null) : null;
        if (choice?.hunted && !leavesLocalWeights(spoken)) {
          const c = cal();
          log('weight_hunter', { model: choice.model, role: choice.role, availability: choice.availability, swap: false });
          const answer = await localModelTurn(choice.model, spoken, { ...briefFor(spoken, choice.model), temperature: c.writer.temperature, context: c.writer.context, ...taskOllama(choice) });
          await session.say(answer);
        } else await (brain ? brain.runTurn(spoken) : session.runTurn(spoken, { owner: true }));
        }
      }
    } catch (error) {
      console.error(`  ✗ ${error?.message || error}`);
    }
    rl.prompt();
  };
  function openConsole() {
    rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you › ' });
    rl.on('line', onLine);
    rl.on('close', () => { if (!suspended) void shutdown('console closed'); });
  }
  openConsole();
  rl.prompt();
  return new Promise(() => {});
}

/**
 * A paired phone's turn (or a job inbox job) as the bar's own control line: `typed-turn <base64 JSON>\n`, one line, so the
 * phone's text can never become a control line. It carries the phone's stable conversationId (a resuming thread) and its
 * latest field photo as `image`. `source: 'job'` is the only source ever written, and only for a job-inbox turn: it
 * demotes the turn to propose-only. Nothing in `meta` can promote a turn (no 'owner-voice', no 'typed' claim).
 */
export function phoneTurnLine(text, meta = {}) {
  const turn = { text, model: 'auto', ...(meta?.conversationId ? { conversationId: meta.conversationId } : {}), ...(meta?.image ? { image: meta.image } : {}), ...(meta?.source === 'job' ? { source: 'job' } : {}) };
  return `typed-turn ${Buffer.from(JSON.stringify(turn), 'utf8').toString('base64')}\n`;
}

/** The saved voice authority (`kingmaker voice`), or '' when none was chosen. */
export function savedVoiceAuthority(paths, read = (p) => readFileSync(p, 'utf8')) {
  try { return read(join(paths.state, 'voice-authority')).trim(); } catch { return ''; }
}

const VOICE_MODE_LINES = Object.freeze({
  owner: 'owner (default): what Kingmaker hears while awake is your word, the same as typing it. Waking it is the only gate.',
  verified: 'verified: only your enrolled voice (kingmaker enroll) is your word; anyone else can ask but not act.',
  propose: 'propose: spoken commands only propose; approvals are typed at the console.',
});

/** `kingmaker voice [owner|verified|propose]`: show or set (typed at a terminal) what your spoken word can do. */
async function cmdVoice(args) {
  const paths = resolvePaths();
  const want = String(args[0] ?? '').trim().toLowerCase();
  const saved = savedVoiceAuthority(paths);
  const now = resolveVoiceAuthority(process.env, saved);
  if (!want) {
    const from = process.env.SOL_GHOST_VOICE_AUTHORITY ? 'SOL_GHOST_VOICE_AUTHORITY' : saved ? 'saved' : 'default';
    console.log(`voice authority: ${VOICE_MODE_LINES[now]} (${from})`);
    return 0;
  }
  if (!VOICE_AUTHORITIES.includes(want)) { console.error(`usage: kingmaker voice [${VOICE_AUTHORITIES.join('|')}]`); return 2; }
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) { console.error('✗ What your voice can do is set by you at a terminal.'); return 78; }
  mkdirSync(paths.state, { recursive: true, mode: 0o700 });
  writeFileSync(join(paths.state, 'voice-authority'), `${want}\n`, { mode: 0o600 });
  console.log(`voice authority: ${VOICE_MODE_LINES[want]}`);
  if (process.env.SOL_GHOST_VOICE_AUTHORITY && process.env.SOL_GHOST_VOICE_AUTHORITY.trim().toLowerCase() !== want) console.log(`! SOL_GHOST_VOICE_AUTHORITY=${process.env.SOL_GHOST_VOICE_AUTHORITY} in this shell still wins here.`);
  console.log('Takes effect the next time Kingmaker starts.');
  return 0;
}

async function cmdEnroll(args) {
  const paths = resolvePaths();
  const running = readDaemonState(paths);
  const blockers = enrollBlockers({
    stdinTTY: process.stdin.isTTY === true,
    stdoutTTY: process.stdout.isTTY === true,
    ghostRunningPid: running && pidAlive(running.pid) ? running.pid : null,
    micTool: args.includes('--forget') || existsSync('/opt/homebrew/bin/sox') || existsSync('/opt/homebrew/bin/ffmpeg'),
    sttReady: args.includes('--forget') || resolveVoiceTranscription(paths.voice).engine!=='unavailable',
    speakerReady: args.includes('--forget') || (existsSync(paths.voice.speaker) && existsSync(paths.voice.speakerModel)),
  });
  if (blockers.length) { for (const b of blockers) console.error(`✗ ${b}`); return 78; }

  const ipc = createConsoleIpc({ onProgress: () => {} });
  let owner;
  try {
    // No attestation key here: enrollment mints nothing. The voice path is not running at all.
    owner = await openOwnerVoice({ paths, attestationKeyHex: undefined, ipcMain: ipc.ipcMain, isAuthoritativeSender: ipc.isAuthoritativeSender });
  } catch (error) {
    console.error(`✗ The engine's owner-voice modules did not load from ${paths.ownerVoiceModules}: ${error?.message || error}`);
    return 1;
  }
  const IPC = owner.modules.OWNER_VOICE_IPC;
  let rl = null;   // opened only after the buttons have finished with the keyboard
  let mic = null;
  const stop = () => { try { mic?.kill('SIGTERM'); } catch { /* gone */ } try { rl?.close(); } catch { /* closed */ } owner.dispose(); };
  // Ctrl-C reaches readline (raw TTY), not the process; a closed terminal or a kill arrives as a signal. Each one
  // cancels: the samples are wiped, the speaker model and the mic stop, nothing is saved.
  let quitting = false;
  const quit = (code) => { if (quitting) return; quitting = true; console.log('\nCancelled. Nothing was saved.'); void ipc.invoke(IPC.enrollCancel).finally(() => { stop(); process.exit(code); }); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => quit(130));
  try {
    const status = await ipc.invoke(IPC.status);
    if (args.includes('--forget')) {
      if (!status.enrolled && status.state !== 'corrupt' && status.state !== 'reenroll_required') { console.log('No voiceprint is enrolled.'); }
      if (!(await askOwner({ body: 'Delete your voiceprint and its Keychain key?', yes: 'Delete it' })).ok) { console.log('Not deleted.'); return 1; }
      const r = await ipc.invoke(IPC.forget);
      const key = owner.safeStorage.destroyKey();
      console.log(`${r.removed ? 'Voiceprint deleted (zero-filled, then removed)' : 'No voiceprint file was there'}; Keychain key ${key.removed ? 'deleted, so any old copy (a backup) can no longer be opened' : 'was not there'}.`);
      return r.ok && key.ok ? 0 : 1;
    }
    if (status.sealing !== 'available') { console.error('✗ The login Keychain is not available (locked?), so a voiceprint cannot be sealed. Nothing was recorded.'); return 1; }
    console.log(status.enrolled
      ? `You already have a voiceprint (${String(status.enrolledAt).slice(0, 10)}, ${status.sampleCount} samples). Enrolling again replaces it.`
      : 'Enroll your voice so that your spoken "yes, go ahead" approves, and nobody else\'s does.');
    console.log(`You'll read ${status.limits.targetSamples} short sentences aloud. Only a voiceprint (numbers, sealed with a key in your Keychain) is kept; no audio is ever stored.`);
    if (!(await askOwner({ body: 'Record your voice now? Only a voiceprint is kept.', yes: 'Start' })).ok) { console.log('Not started.'); return 1; }
    rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => quit(130));

    console.log('Loading the speaker model…');
    const warm = await owner.ov.supervisor.warm({ timeoutMs: 90_000 });
    if (!warm.ok) { console.error(`✗ The speaker model did not start (${warm.reason}).`); return 1; }
    console.log("Learning Kingmaker's own voice first, so its echo can never count as you…");
    const self = await learnSelfPrint(owner.ov);
    if (!self.ok) console.log("  ! Could not learn Kingmaker's voice; its echo is still refused while it is talking.");

    mic = openMicrophone({ exists: existsSync });
    if (!mic) { console.error('✗ No microphone tool (brew install sox).'); return 1; }
    const segmenter = createSegmenter({ endSilenceMs: 900 });
    const pending = [];
    let wake = null;
    const push = (item) => { if (wake) { const w = wake; wake = null; w(item); } else pending.push(item); };
    let listening = false;
    mic.stdout.on('data', (chunk) => {
      if (!listening) return;
      for (const utt of segmenter.push(chunk)) { listening = false; push({ kind: 'utterance', utt }); }
    });
    mic.once('exit', () => push({ kind: 'end' }));
    rl.on('line', (text) => push({ kind: 'line', text }));
    rl.on('close', () => { if (!quitting) push({ kind: 'end' }); });
    const next = () => {
      for (const u of pending.splice(0).filter((p) => p.kind === 'utterance')) u.utt.samples.fill(0); // stale audio: never a sample
      segmenter.reset();
      listening = true;
      return new Promise((resolve) => { wake = resolve; });
    };
    console.log('Speak each sentence when it appears. Type "done" to finish after 3, "cancel" to stop.');
    const result = await runEnrollment({
      ov: owner.ov, ipc, channels: IPC, next,
      transcribe: (samples) => transcribeVoiceSamples(samples, paths.voice, {language: process.env.SOL_GHOST_LANG || 'en'}),
      embed: (samples) => embedUtterance(owner.ov, samples, { timeoutMs: 20_000 }),
      out: (line) => console.log(line),
    });
    if (!result.ok) { console.error(`✗ Not enrolled: ${result.reason}${result.meanPairwise !== undefined ? ` (consistency ${result.meanPairwise}/${result.minPairwise})` : ''}. Nothing was saved.`); return 1; }
    console.log(`✓ Enrolled: ${result.sampleCount} samples, consistency ${result.meanPairwise} (lowest ${result.minPairwise}). Sealed in ${paths.state}/owner-voice with a key in your login Keychain.`);
    console.log(resolveVoiceAuthority(process.env, savedVoiceAuthority(paths)) === 'verified'
      ? 'Start Kingmaker again; a spoken "yes, go ahead" in your voice now approves.'
      : 'To make only your voice count, run: kingmaker voice verified   (then start Kingmaker again).');
    return 0;
  } finally {
    stop();
  }
}

/**
 * Pure: one line about the mac provider from the /api/agent/status body. The hands named are the ones the server
 * says it is driving with (its mac detail): Hands of Horus, with its version and tool count when known, or ghost-os.
 */
export function handsLine(body, horus = null) {
  const mac = (body?.providers ?? []).find((p) => p.providerId === 'mac');
  if (!mac) return { live: false, line: 'Hands: no Mac provider in this build.' };
  const live = mac.state === 'LIVE' && mac.toolCount > 0;
  if (!live) return { live, line: `Hands: not live yet — ${mac.state}: ${mac.detail}.` };
  if (/Hands of Horus/.test(String(mac.detail ?? ''))) {
    const version = horus?.version ? ` ${horus.version}` : '';
    const tools = horus?.toolCount ? `${horus.toolCount} tools, ` : '';
    return { live, line: `Hands: ${HANDS_NAMES.peekaboo}${version} live (${tools}${mac.toolCount} Mac tools, ${body.toolCount} tools in all).` };
  }
  return { live, line: `Hands: ghost-os live (${mac.toolCount} Mac tools, ${body.toolCount} tools in all).` };
}

/** The Peekaboo binary the backend env launches (SOLOMON_PEEKABOO_MCP_CMD's first word), or null. Pure. */
export function handsBinary(backendEnv) {
  const raw = String(backendEnv?.SOLOMON_PEEKABOO_MCP_CMD ?? '').trim();
  if (!raw) return null;
  try { const argv = JSON.parse(raw); return Array.isArray(argv) && argv[0] ? String(argv[0]) : null; } catch { return raw.split(/\s+/)[0] || null; }
}

/** Pure: is this the window's rule set, with this terminal as the owner? */
export function rulesVerdict(data) {
  if (!data) return { ok: false, line: 'The engine did not report its rules (/api/control/status). Not starting.' };
  if (data.enforced !== true) return { ok: false, line: 'The engine started WITHOUT principal enforcement, so any local program could approve. Not starting.' };
  if (data.principal?.kind !== 'operator_typed') return { ok: false, line: `This console is not recognised as the owner (${data.principal?.kind ?? 'unknown'}). Not starting.` };
  return { ok: true, line: 'Rules: enforced, same as the window. This terminal is the owner console.' };
}

async function warmHands(port, headers, horus = null) {
  let last = { live: false, line: 'Hands: no answer from /api/agent/status.' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const r = await agentStatus(port, { headers }).catch(() => null);
    if (r?.json?.ok) last = handsLine(r.json, horus);
    if (last.live) return last.line;
    await new Promise((res) => setTimeout(res, 3_000));
  }
  return last.line;
}

// The app does not replace itself. With the Launcher here, the Launcher updates it; alone, the newest installer does.
function cmdUpdate() {
  console.error(existsSync('/Applications/Ronin Launcher.app') ? 'Use the Ronin Launcher to check for and install updates.' : 'Download the newest Kingmaker Installer and open it: https://github.com/ronininc/kingmaker/releases/latest');
  return 1;
}

// kingmaker phone setup | test | off, and kingmaker call me "<text>": see lib/phone.mjs. Only ever the owner's number.
async function cmdPhone(args) {
  const sub = args[0];
  if (sub === 'off') { forgetPhone(); console.log('Phone calls are off; the saved numbers and keys are gone.'); return 0; }
  if (sub === 'test') {
    const install = readInstallConfig(resolvePaths().state);
    const r = await callOwner(`This is ${install.wakeWord || 'Kingmaker'}. Phone updates are working.`);
    console.log(r.ok ? 'Calling your phone now.' : `No call: ${r.error}`);
    return r.ok ? 0 : 1;
  }
  if (sub !== 'setup') { console.log(readPhone() ? 'Phone calls are set up. kingmaker phone test | off' : 'Phone calls are not set up: kingmaker phone setup'); return 0; }
  console.log('Opening Twilio in Chrome. Sign in (or sign up), then copy each item when asked.');
  await openKeyPage(TWILIO_CONSOLE).catch(() => null);
  const ask = async (label) => { const b = await readHidden({ prompt: `${label} (hidden, then Enter): ` }); process.stdout.write('\n'); const v = Buffer.from(b).toString('utf8').trim(); b.fill?.(0); return v; };
  try {
    const sid = await ask('Account SID (starts with AC)');
    const token = await ask('Auth Token');
    const from = await readAnswer({ prompt: 'Your Twilio phone number (to call from): ' });
    const to = await readAnswer({ prompt: 'YOUR phone number (the only number Kingmaker will ever call): ' });
    const r = savePhone({ sid, token, from, to });
    console.log(`Saved. Kingmaker calls ${r.to} from ${r.from}. Try it: kingmaker phone test`);
    return 0;
  } catch (e) { console.error(String(e?.message ?? e)); return 1; }
}

async function cmdCall(args) {
  if (args[0] !== 'me') { console.error('Kingmaker only calls you: kingmaker call me "<what to say>"'); return 2; }
  const text = args.slice(1).filter((a) => !a.startsWith('--')).join(' ').trim();
  if (!text) { console.error('usage: kingmaker call me "<what to say>"'); return 2; }
  const r = await callOwner(text);
  console.log(r.ok ? 'Calling your phone now.' : `No call: ${r.error}`);
  return r.ok ? 0 : 1;
}

async function cmdSay(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const text = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--port' && args[i - 1] !== '--conversation').join(' ').trim();
  if (!text) { console.error('usage: kingmaker say "<text>" [--conversation <id>] [--open] [--engine]'); return 2; }
  // The same lanes as the bar: a question the local writer answers from what it knows ("what is the capital of Japan",
  // "spell governance backwards") is answered by the writer with the owner's instructions, not sent to web research,
  // which pasted source sentences back (2026-10-18). Lookups, actions and a continued conversation go to the engine as
  // before; --engine sends anything there.
  if (!flagValue(args, '--conversation') && !args.includes('--engine')) {
    const c = readCalibration(paths.state);
    const route = await routeLane(text, { model: c.router.model });
    if (route.lane === 'write') {
      const writer = writerModel(null);
      const { stable, turn: turnBrief } = conductParts(paths.state, text, { brief: true });
      const memGb = hostMemoryGb();
      const answer = await answerInSeat({ pin: cardConfigured() ? 'card' : null, floor: writer, memGb, list: () => ollamaSized(),
        run: (m, { gb = 0 } = {}) => localModelTurn(m, text, { brief: stable, turnBrief, temperature: c.writer.temperature, context: seatContext(c.writer.context, { gb, memGb }), ...(gb ? { gb } : {}) }) }).catch(() => '');
      if (answer) { console.log(answer); return 0; }
      // The writer didn't answer (Ollama down or busy): the engine takes it, as before.
    }
  }
  const r = await turn(port, { text, conversationId: flagValue(args, '--conversation') });
  // The turn's sources and what Kingmaker made are listed under the answer (nothing opens by itself); --open opens them on
  // the desktop as before. A page the turn was asked to open ("open bbc.com") still opens. SOL_GHOST_OPEN_EVIDENCE=0
  // keeps the desktop untouched.
  let opened = '';
  let links = [];
  if (r.ok && process.env.SOL_GHOST_OPEN_EVIDENCE !== '0') {
    if (args.includes('--open')) {
      const targets = evidenceTargets(r.raw, { port, runtimeHome: paths.runtimeHome });
      if (targets.length) opened = describeWall(await openDesktopWall(targets));
    } else { links = evidenceLinks(r.raw, { port, runtimeHome: paths.runtimeHome }); opened = describeLinks(links, { where: 'below' }); }
    const page = browseTarget(r.raw);
    if (page) opened = [opened, describeBrowse(await openDesktopWall([page], { chromeOnly: true }))].filter(Boolean).join(' ');
  }
  console.log(r.spoken ? `${r.spoken}${opened ? ` ${opened}` : ''}` : `(HTTP ${r.status})`);
  if (links.length) console.log(['Sources:', ...links.map((l) => `  ${l.title} — ${l.url}`)].join('\n'));
  if (r.readBack && !r.proposalId) console.log('↳ read back, not made. This shell cannot make it go: the owner asks Kingmaker for the same thing (by voice or at the console) and says go ahead.');
  else if (r.confirmationRequired) console.log('↳ proposed. Approve it at the Kingmaker console (y), or it expires.');
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

/**
 * `kingmaker job "<text>"`: one job into the running Kingmaker's bar from an automation agent (Codex, Claude Code, a
 * soak), with no window, menu-bar click or Accessibility (lib/job-inbox.mjs). It is a typed bar turn: the same gates, shown
 * in the bar, answered in bar.log. It can only propose: "yes"/"no"/"approve"/"cancel"…, / and : commands are refused.
 * Waits for the turn to end and prints the answer (--json: the whole job record, for soak evidence). A running build
 * without the inbox (0.3.0 and older) gets the job through kingmaker://bar with the bar link key instead.
 */
async function cmdJob(args) {
  const paths = resolvePaths();
  const json = args.includes('--json');
  const out = (o, text) => { console.log(json ? JSON.stringify(o, null, 2) : text); };
  if (args[0] === 'website-draft') {
    let stdin = false, openBotUiSession;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--stdin' && !stdin) stdin = true;
      else if (args[i] === '--openbot-ui-session' && openBotUiSession === undefined && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--')) openBotUiSession = args[++i];
      else { stdin = false; break; }
    }
    if (!stdin || process.stdin.isTTY) {
      console.error('Usage: kingmaker job website-draft --stdin [--openbot-ui-session <id>] < approved-draft.json');
      return 2;
    }
    try {
      const parts = []; let size = 0;
      for await (const chunk of process.stdin) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > 16000) throw Error('STUDIO_WEBSITE_ENVELOPE_TOO_LARGE');
        parts.push(bytes);
      }
      const envelope = JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(Buffer.concat(parts)));
      const result = await submitApprovedWebsiteJob({state:paths.state,envelope,...(openBotUiSession !== undefined ? {openBotUiSession} : {})});
      console.log(JSON.stringify(result));
      return 0;
    } catch (e) {
      const known = ['EXACT_WEBSITE_APPROVAL_ENVELOPE_REQUIRED','STUDIO_WEBSITE_ENVELOPE_TOO_LARGE',
        'NO_STUDIO_INBOX','STUDIO_WEBSITE_NOT_AUTHORIZED_OR_UNAVAILABLE','OPENBOT_UI_SESSION_INVALID'];
      console.error(known.includes(e.message) ? e.message : 'STUDIO_WEBSITE_SUBMISSION_UNCONFIRMED_DO_NOT_RETRY');
      return 1;
    }
  }
  if (args[0] === 'status') {
    if (!args[1]) { console.error('usage: kingmaker job status <id> [--json]'); return 2; }
    try { const j = await waitJob({ state: paths.state, id: args[1], timeoutMs: 0 }); out(j, j.ok ? `${j.id}: ${j.state}\n${j.answer.join('\n')}` : `✗ ${j.error}`); return j.ok ? 0 : 1; }
    catch (e) { console.error(`✗ ${e.code === 'NO_INBOX' ? 'Kingmaker is not running (or this build has no job inbox).' : e.message}`); return 1; }
  }
  const valued = new Set(['--conversation', '--timeout', '--check', '--check-report']);
  const text = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1])).join(' ').trim();
  if (!text) { console.error('usage: kingmaker job "<text>" [--conversation C] [--no-wait] [--timeout S] [--check QUESTION] [--check-report FILE] [--json]'); return 2; }
  const why = jobRefusal(text);
  if (why) { console.error(`✗ ${why}: a job can only propose. Approving, cancelling and bar/console commands stay the owner's, at the bar.`); return 2; }
  const timeoutMs = Math.max(1, Number(flagValue(args, '--timeout') || 180)) * 1000;
  if (!findInbox(paths.state)) {
    if (!existsSync(barKeyFile(paths.state))) { console.error('✗ No bar link key: open Kingmaker.app once first.'); return 1; }
    const r = await sendByLink({ state: paths.state, text, waitMs: args.includes('--no-wait') ? 0 : timeoutMs }).catch((e) => ({ ok: false, error: e.code || e.message }));
    out(r, r.ok ? (r.answer.join('\n') || '(sent to the bar; no answer in bar.log yet)') : `✗ ${r.error}`);
    return r.ok ? 0 : 1;
  }
  let job;
  try { job = await submitJob({ state: paths.state, text, conversation: flagValue(args, '--conversation') }); }
  catch (e) { console.error(`✗ ${e.code || e.message}`); return 1; }
  if (args.includes('--no-wait')) { out(job, job.id); return 0; }
  const r = await waitJob({ state: paths.state, id: job.id, timeoutMs }).catch((e) => ({ ok: false, error: e.code || e.message }));
  const checkQuestion = flagValue(args, '--check');
  if (checkQuestion && r.ok && !r.timedOut) {
    const { runCheckGate, mergeGateIntoReport } = await import('./freebuff-helper.mjs');
    const gate = await runCheckGate({ question: checkQuestion, work: (r.answer || []).join('\n') || 'No answer was recorded.' });
    const checkReport = flagValue(args, '--check-report');
    if (checkReport) gate.reportWritten = mergeGateIntoReport(checkReport, gate);
    r.check = gate;
  }
  const checkLine = r.check ? `\ncheck: ${r.check.ran ? `${r.check.verdict} (${r.check.lane}, ${r.check.model}; advisory, not proof)` : `not run (${r.check.error})`}` : '';
  out(r, r.ok ? `${r.answer.join('\n') || '(no answer in bar.log)'}${checkLine}${r.timedOut ? `\n(still ${r.state}; kingmaker job status ${r.id})` : ''}` : `✗ ${r.error}`);
  return r.ok && !r.timedOut ? 0 : 1;
}

/**
 * `kingmaker key <provider>`: an API key from this terminal into Kingmaker's vault, as the owner. Owner calls need
 * the launch nonce. A running Kingmaker keeps it in its console's memory and nowhere else, so then the key is
 * taken there (`:key <provider>`, or say "connect my <provider> key"). A headless engine that minted its own
 * (the Linux service, desktop/headless-server.mjs) left it in a 0600 file for its owner; this reads that.
 */
async function cmdKey(args) {
  const paths = resolvePaths();
  const word = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--port' && args[i - 1] !== '--runtime-home').join(' ').trim();
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) { console.error('✗ A key is pasted at a terminal: run this in one.'); return 78; }
  const explicitHome = flagValue(args, '--runtime-home');
  const running = readDaemonState(paths);
  if (!explicitHome && running && pidAlive(running.pid)) {
    console.error(`✗ Kingmaker (pid ${running.pid}) holds this launch's owner secret in its console, and nowhere else. Type  :key ${word || '<provider>'}  in that console, or say "connect my ${word || 'GitHub'} key".`);
    return 78;
  }
  const secret = readOwnerNonce(explicitHome || paths.runtimeHome);
  if (!secret.ok) { console.error(`✗ ${secret.reason} Start Kingmaker (kingmaker start) and type :key ${word || '<provider>'} in its console, or point --runtime-home at a headless engine's runtime home.`); return 78; }
  const port = resolvePort(args, paths);
  if (!(await health(port).catch(() => null))?.ok) { console.error(`✗ Kingmaker is not answering on 127.0.0.1:${port}.`); return 1; }
  const r = await runKeyFlow({ port, nonce: secret.value, provider: word, speak: args.includes('--quiet') ? () => {} : (line) => { speak(line); } });
  return r.ok ? 0 : 1;
}

/** Pure: a console line's words, honouring "double" and 'single' quotes. */
export function splitConsoleWords(line) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of String(line ?? '').matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** `:craft <app> …` typed at the owner console → { text, notes } or { error }. */
export async function consoleCraftTurn(line, paths, stage = stageCraftInput) {
  const [, appWord, ...rest] = splitConsoleWords(line);
  const app = craftApp(appWord);
  if (!app) return { error: `:craft <app> [what to do…] [--input <file>] [--says "<words>"]; the seven: ${CRAFT_APP_IDS.join(', ')}` };
  const { words, inputs, says } = parseCraftArgs(rest);
  const notes = app.id === 'lightcraft' ? [`! LightCraft: ${LIGHTCRAFT_LIMITS}`] : [];
  let inputName = null;
  for (const src of inputs) {
    try {
      const staged = await stage(src.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'), craftInboxDir(paths), { app });
      notes.push(`${staged.reused ? 'already in' : 'copied into'} the ArtCraft inbox: ${staged.name}`, ...staged.notes.map((n) => `! ${n}`));
      inputName ??= staged.name;
    } catch (error) { return { error: error.message }; }
  }
  const asked = craftTurnText(app, words, { says, inputName });
  return asked.error ? asked : { text: asked.text, notes };
}

/** Pure: `craft` arguments → words, inputs (--input, repeatable), --says, --conversation, --jobs and bare flags. */
export function parseCraftArgs(args) {
  const parsed = { words: [], inputs: [], says: null, conversation: undefined, jobs: undefined, flags: new Set() };
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === '--input' || a === '-i') { if (args[i + 1] !== undefined) parsed.inputs.push(String(args[++i])); continue; }
    if (a === '--says') { parsed.says = args[i + 1] !== undefined ? String(args[++i]) : null; continue; }
    if (a === '--conversation') { parsed.conversation = args[++i]; continue; }
    if (a === '--jobs') { parsed.jobs = Number(args[++i]); continue; }
    if (a === '--port') { i += 1; continue; }
    if (a.startsWith('--')) { parsed.flags.add(a); continue; }
    parsed.words.push(a);
  }
  return parsed;
}

/** Pure: what an ArtCraft turn made (data.output of a run), as lines. */
export function craftOutputLines(raw) {
  const o = raw?.data?.output;
  if (!o || typeof o !== 'object' || !/^artcraft_job/.test(String(o.kind ?? ''))) return [];
  const lines = (o.outputs ?? []).map((f) => `  ⇢ ${f.role}: ${f.url ?? '?'} (${f.mime}, ${f.bytes} bytes, sha256 ${String(f.sha256 ?? '').slice(0, 12)}…)`);
  if (o.receiptUrl) lines.push(`  ⇢ receipt: ${o.receiptUrl}${o.receiptSigned ? ' (signed)' : ' (unsigned)'}; network ${o.networkKernelBlocked ? 'kernel-blocked' : 'NOT kernel-blocked'}`);
  if (o.status && o.kind === 'artcraft_job_unavailable') lines.push(`  ⇢ ${o.status}${o.reason ? `: ${o.reason}` : ''}`);
  return lines;
}

async function craftStatus(paths, port) {
  const report = await craftDoctor(paths);
  for (const line of craftDoctorLines(report)) console.log(line);
  const r = await artcraftDoctor(port).catch(() => null);
  console.log(r?.ok ? engineCraftLine(r.json?.data, port) : `The engine on :${port}: ${r ? `no ArtCraft report (HTTP ${r.status})` : 'not answering (kingmaker start)'}.`);
  return 0;
}

/**
 * `kingmaker craft <app> …`: one sentence to the engine's ArtCraft lane, never a run of the app itself. Inputs are
 * copied into the ArtCraft inbox first (the adapter reads only inside its data root). Authority is the caller's:
 * with a headless engine's owner secret (and no Kingmaker console holding this launch's) the turn is the owner's
 * and a write runs after a typed "go ahead" here; otherwise it is a local program's, so a write is only proposed.
 */
async function craftJob(paths, app, args, port) {
  const { words, inputs, says, conversation, flags } = parseCraftArgs(args);
  let inputName = null;
  for (const src of inputs) {
    try {
      const staged = await stageCraftInput(src, craftInboxDir(paths), { app });
      console.log(`${staged.reused ? 'Already in' : 'Copied into'} the ArtCraft inbox: ${staged.name}`);
      for (const note of staged.notes) console.log(`! ${note}`);
      inputName ??= staged.name;
    } catch (error) { console.error(`✗ ${error.message}`); return 1; }
  }
  const asked = craftTurnText(app, words, { says, inputName });
  if (asked.error) { console.error(`✗ ${asked.error}`); return 2; }
  if (app.id === 'lightcraft') console.log(`! LightCraft: ${LIGHTCRAFT_LIMITS}`);
  const running = readDaemonState(paths);
  const consoleHolds = Boolean(running && pidAlive(running.pid));
  const secret = flags.has('--propose') || consoleHolds ? null : readOwnerNonce(paths.runtimeHome);
  const owner = secret?.ok === true;
  const headers = owner ? { [DESKTOP_NONCE_HEADER]: secret.value } : {};
  const kind = classifyCraftAsk(app, asked.text);
  console.log(`→ Kingmaker (${owner ? 'as the owner' : 'propose-only'}, ${kind}): ${asked.text}`);
  // A read runs on this turn and a go-ahead runs the job inside its turn: FilmCraft can wait for the heavy slot.
  let r = await turn(port, { text: asked.text, conversationId: conversation, headers, timeoutMs: 20 * 60_000 }).catch((error) => ({ ok: false, status: 0, spoken: `Kingmaker is not answering on 127.0.0.1:${port} (${error.message}). Start it: kingmaker start` }));
  console.log(r.spoken || `(HTTP ${r.status})`);
  if (r.ok && r.confirmationRequired) {
    if (owner && process.stdin.isTTY === true) {
      const { ok: go } = await askOwner({ title: 'Make it?', body: String(r.spoken || asked.text).slice(0, 2300) });
      r = await turn(port, { text: go ? 'go ahead' : 'cancel', conversationId: r.conversationId, headers, timeoutMs: 20 * 60_000 });
      console.log(r.spoken || `(HTTP ${r.status})`);
    } else {
      if (r.proposalId) console.log(`↳ proposed (${r.proposalId}). The owner approves it at the Kingmaker console (y) or by voice; this shell cannot.`);
      else console.log(`↳ read back, not made. This shell cannot make it go. The owner makes it by saying or typing to Kingmaker${consoleHolds ? ` (pid ${running.pid})` : ''}:  ${asked.text}  then go ahead (at the console: y).`);
    }
  }
  for (const line of craftOutputLines(r.raw)) console.log(line);
  if (r.ok && !flags.has('--no-open') && process.env.SOL_GHOST_OPEN_EVIDENCE !== '0') {
    const targets = evidenceTargets(r.raw, { port, runtimeHome: paths.runtimeHome });
    if (targets.length) console.log(describeWall(await openDesktopWall(targets)));
  }
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

async function cmdCraft(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const [sub = 'status', ...rest] = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port'));
  if (sub === 'status' || sub === 'doctor' || sub === 'list') return craftStatus(paths, port);
  if (sub === 'install') {
    const { words, jobs, flags } = parseCraftArgs(rest);
    const wanted = !words.length || (words.length === 1 && words[0] === 'all') ? [...CRAFT_APP_IDS] : words;
    const unknown = wanted.filter((w) => !craftApp(w));
    if (unknown.length) { console.error(`✗ Not an ArtCraft app: ${unknown.join(', ')}. The seven: ${CRAFT_APP_IDS.join(', ')}`); return 2; }
    const ids = [...new Set(wanted.map((w) => craftApp(w).id))];
    const r = await installCraftApps(ids, { binDir: craftBinDir(paths), workDir: craftWorkDir(paths), jobs: Number.isInteger(jobs) && jobs > 0 ? jobs : defaultJobs(), keepBuild: flags.has('--keep-build') });
    return r.ok ? 0 : 1;
  }
  if (sub === 'clean') { console.log(cleanCraftWork(craftWorkDir(paths)) ? `Removed the kept build folders in ${craftWorkDir(paths)}.` : 'No kept build folders.'); return 0; }
  const app = craftApp(sub);
  if (!app) {
    console.error(`usage: kingmaker craft [status] | install [app…] [--jobs N] [--keep-build] | clean | <app> [what to do…] [--input <file>] [--says "<words>"] [--propose] [--no-open]\nThe seven: ${CRAFT_APPS.map((a) => `${a.id} (${a.serves}${a.input ? `; needs ${a.input}` : ''})`).join(', ')}`);
    return 2;
  }
  return craftJob(paths, app, rest, port);
}

/**
 * `kingmaker build …`: Kingmaker's handle on the engine's universal builder (CodeGen). The ask goes to the turn
 * loop as one well-formed sentence; the engine routes it to codegen and reads back a plan held on "go ahead"
 * (never POST /api/codegen/execute, which would run at once). A build is read back and runs only on the owner's
 * word — as the owner here (a typed "go ahead" when a headless engine's secret is ours and no console holds this
 * launch), else proposed. `build status` reads the projects already built (no write). Deploy and agent edits are
 * owner-console only and not wired here.
 */
async function cmdBuild(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const rest = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port'));
  const flags = new Set(rest.filter((a) => a.startsWith('--')));
  const words = rest.filter((a) => !a.startsWith('--'));
  if (classifyBuildAsk(words) === 'status') {
    const r = await codegenProjects(port).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) { console.error(`✗ The engine on :${port} is not answering (${r.error?.message ?? `HTTP ${r.status}`}). Start it: kingmaker start`); return 1; }
    const list = Array.isArray(r.json?.data) ? r.json.data : Array.isArray(r.json?.data?.projects) ? r.json.data.projects : Array.isArray(r.json?.projects) ? r.json.projects : [];
    console.log(list.length ? list.map((p) => projectLine(p)).join('\n') : 'Nothing built yet. Say what to build, e.g.: kingmaker build a tracker for my leads');
    return 0;
  }
  const projectId = flagValue(rest, '--project') ?? null;
  const asked = buildTurnText(words, { projectId });
  if (asked.error) { console.error(`✗ ${asked.error}`); return 2; }
  const running = readDaemonState(paths);
  const consoleHolds = Boolean(running && pidAlive(running.pid));
  const secret = flags.has('--propose') || consoleHolds ? null : readOwnerNonce(paths.runtimeHome);
  const owner = secret?.ok === true;
  const headers = owner ? { [DESKTOP_NONCE_HEADER]: secret.value } : {};
  console.log(`→ Kingmaker (${owner ? 'as the owner' : 'propose-only'}, ${asked.kind}): ${asked.text}`);
  let r = await turn(port, { text: asked.text, headers, timeoutMs: 20 * 60_000 }).catch((error) => ({ ok: false, status: 0, spoken: `Kingmaker is not answering on 127.0.0.1:${port} (${error.message}). Start it: kingmaker start` }));
  console.log(r.spoken || `(HTTP ${r.status})`);
  if (r.ok && r.confirmationRequired) {
    if (owner && process.stdin.isTTY === true) {
      const { ok: go } = await askOwner({ title: 'Build it?', body: String(r.spoken || asked.text).slice(0, 2300) });
      r = await turn(port, { text: go ? 'go ahead' : 'cancel', conversationId: r.conversationId, headers, timeoutMs: 20 * 60_000 });
      console.log(r.spoken || `(HTTP ${r.status})`);
    } else if (r.proposalId) {
      console.log(`↳ proposed (${r.proposalId}). The owner approves it at the Kingmaker console (y) or by voice; this shell cannot.`);
    } else {
      console.log(`↳ read back, not built. This shell cannot make it go. The owner builds it by saying or typing to Kingmaker${consoleHolds ? ` (pid ${running.pid})` : ''}:  ${asked.text}  then go ahead (at the console: y).`);
    }
  }
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

/**
 * `kingmaker research …`: Kingmaker's handle on the engine's Native Internet / governed research lane. The question
 * goes to the turn loop (workflowRoute: research), which answers now under the engine's internet governance (online
 * mode + consent, egress firewall); a refusal is relayed, and there is no other outbound path. `research source
 * [<mode>]` reads or sets where research looks first — setting it is an owner write (the engine's requireOperatorTyped
 * admits only this launch's nonce), so it works only with the owner secret here, never propose-only.
 */
async function cmdResearch(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const rest = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port'));
  const words = rest.filter((a) => !a.startsWith('--'));
  if ((words[0] ?? '').toLowerCase() === 'source') {
    const want = words[1];
    if (!want) {
      const r = await researchSource(port).catch((error) => ({ ok: false, status: 0, error }));
      if (!r.ok) { console.error(`✗ The engine on :${port} is not answering (${r.error?.message ?? `HTTP ${r.status}`}). Start it: kingmaker start`); return 1; }
      console.log(sourceLine(r.json?.data ?? r.json ?? {}));
      return 0;
    }
    const norm = normalizeResearchMode(want);
    if (norm.error) { console.error(`✗ ${norm.error}`); return 2; }
    const secret = readOwnerNonce(paths.runtimeHome);
    if (secret?.ok !== true) { console.error(`✗ Setting the research source is the owner's word (console only). One of: ${RESEARCH_MODES.join(', ')}.`); return 2; }
    const r = await setResearchSource(port, norm.mode, { nonce: secret.value }).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) { console.error(`✗ Could not set it (${r.error?.message ?? `HTTP ${r.status}`}).`); return 1; }
    console.log(sourceLine(r.json?.data ?? { mode: norm.mode }));
    return 0;
  }
  const asked = researchTurnText(words);
  if (asked.error) { console.error(`✗ ${asked.error}`); return 2; }
  console.log(`→ Kingmaker (research): ${asked.text}`);
  const r = await turn(port, { text: asked.text, timeoutMs: 10 * 60_000 }).catch((error) => ({ ok: false, status: 0, spoken: `Kingmaker is not answering on 127.0.0.1:${port} (${error.message}). Start it: kingmaker start` }));
  console.log(r.spoken || `(HTTP ${r.status})`);
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

/**
 * `kingmaker merchant clover dry-run|apply`: Kingmaker's handle on the engine's Clover write-lane. A dry-run
 * proposes (changes nothing, no nonce); apply is the live register write — the engine fails closed without
 * operatorConfirmed and runs only for an owner/operator principal, so it works only with the owner secret here, is
 * read back first, and is never reachable from `say`/MCP. `--fixture` drives the engine's Donatita fixture; without
 * a live connector apply returns CLOVER_WRITE_CONFIG_REQUIRED and the register is not touched.
 */
async function cmdMerchant(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const rest = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port'));
  const [target, verb] = rest.filter((a) => !a.startsWith('--'));
  if (target !== 'clover' || !['dry-run', 'apply'].includes(verb)) {
    console.error('usage: kingmaker merchant clover dry-run | apply [--fixture] [--merchant <name>] [--item <label>] [--modifier-group <label>] [--max <n>]\nOnly Clover is wired. A dry-run proposes; apply is the owner\'s word at the console.');
    return 2;
  }
  const intent = cloverIntentBody({
    fixture: rest.includes('--fixture'),
    merchant: flagValue(rest, '--merchant') ?? null,
    item: flagValue(rest, '--item') ?? null,
    modifierGroup: flagValue(rest, '--modifier-group') ?? null,
    maxSelections: Number.isInteger(Number(flagValue(rest, '--max'))) ? Number(flagValue(rest, '--max')) : null,
  });
  if (!intent.fixtureMode) console.log('! No snapshot source: a live Clover snapshot is not wired through this CLI yet. Use --fixture to exercise the governed path.');

  const dr = await cloverDryRun(port, intent).catch((error) => ({ ok: false, status: 0, error }));
  if (!dr.ok) { console.error(`✗ The engine on :${port} did not run the dry-run (${dr.error?.message ?? `HTTP ${dr.status}`}). Start it: kingmaker start`); return 1; }
  const drData = dr.json?.data ?? {};
  for (const line of diffLines(drData)) console.log(line);

  if (verb === 'dry-run') return 0;

  // apply: owner only, read back, runs on a typed "go ahead".
  const secret = readOwnerNonce(paths.runtimeHome);
  if (secret?.ok !== true) {
    console.log('↳ read back, not applied. Applying to the Clover register is the owner\'s word (console only); this shell cannot.');
    return 2;
  }
  const body = cloverApplyBody(intent, drData);
  if (process.stdin.isTTY !== true) {
    console.log('↳ read back. Re-run at the owner console and press Yes to apply.');
    return 2;
  }
  if (!(await askOwner({ title: 'Apply this to the Clover register?', body: `${diffLines(drData).join('\n').slice(0, 2000)}\n(The full list is in the terminal.)` })).ok) { console.log('Cancelled. The register was not touched.'); return 0; }
  const ap = await cloverApply(port, body, { nonce: secret.value }).catch((error) => ({ ok: false, status: 0, error }));
  const outcome = applyOutcome(ap.status, ap.json?.data ?? { error: ap.error?.message });
  console.log(outcome.line);
  return outcome.applied ? 0 : 1;
}

/**
 * `kingmaker fabricate …` (alias `cad`): Kingmaker's handle on the engine's Fabrication lane, PLANNING-ONLY. The
 * ask goes to the turn loop (workflowRoute: fabrication → planFabrication), which plans a part and proposes it and
 * never executes. This handle exposes no execution path: it never calls the engine's /execute, /search-decision or
 * /adapter/dispatch routes, and an execution / real-machine ask is refused before it becomes a turn. If the engine
 * ever read a plan back for a go-ahead, this handle declines it — planning only.
 */
async function cmdFabricate(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const words = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port') && !a.startsWith('--'));
  const asked = fabricateTurnText(words);
  if (asked.error) { console.error(`✗ ${asked.error}`); return 2; }
  console.log(`→ Kingmaker (fabrication, planning only): ${asked.text}`);
  const r = await turn(port, { text: asked.text, timeoutMs: 10 * 60_000 }).catch((error) => ({ ok: false, status: 0, spoken: `Kingmaker is not answering on 127.0.0.1:${port} (${error.message}). Start it: kingmaker start` }));
  console.log(r.spoken || `(HTTP ${r.status})`);
  // Planning-only: never send a go-ahead. If the engine read something back, say what this handle will and won't do.
  if (r.ok && r.confirmationRequired) console.log('↳ planning only. This handle plans and proposes; it does not execute a fabrication job or run a machine.');
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

/**
 * `kingmaker twin list|show|back-burner|export|task`: Kingmaker's surface on the engine's Project Twins (Class C,
 * which had no Kingmaker entry). The engine's routes are read-and-record only (every write is noExternalSideEffect),
 * so list/show/back-burner/export are plain reads. The one owner decision — a back-burner task action
 * (approve/edit/reject/defer/continue) — Kingmaker holds behind the owner's word and a read-back, so `say`/MCP
 * cannot make it. No turn-loop route reaches Project Twins; these call the routes directly.
 */
async function cmdTwin(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const rest = args.filter((a, i) => !(a === '--port' || args[i - 1] === '--port'));
  const words = rest.filter((a) => !a.startsWith('--'));
  const [sub = 'list', id, taskId, action, ...draft] = words;
  const fail = (r) => { console.error(`✗ The engine on :${port} did not answer (${r.error?.message ?? `HTTP ${r.status}`}${r.json?.error ? `: ${r.json.error}` : ''}). Start it: kingmaker start`); return 1; };

  if (sub === 'list') {
    const r = await projectTwins(port).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) return fail(r);
    const list = r.json?.data?.projectTwins ?? [];
    console.log(list.length ? list.map((t) => twinLine(t)).join('\n') : 'No Project Twins yet.');
    return 0;
  }
  if (!id) { console.error('usage: kingmaker twin list | show <id> | back-burner <id> | export <id> | task <id> <taskId> <approve|edit|reject|defer|continue> [text] (task is the owner\'s, at the console)'); return 2; }
  if (sub === 'show') {
    const r = await projectTwin(port, id).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) return fail(r);
    console.log(twinLine(r.json?.data?.projectTwin ?? {}));
    return 0;
  }
  if (sub === 'back-burner') {
    const r = await projectTwinBackBurner(port, id).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) return fail(r);
    for (const line of backBurnerLines(r.json?.data ?? {})) console.log(line);
    return 0;
  }
  if (sub === 'export') {
    const r = await projectTwinExport(port, id).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) return fail(r);
    console.log(JSON.stringify(r.json?.data?.exportSummary ?? {}, null, 2));
    return 0;
  }
  if (sub === 'task') {
    if (!taskId || !action) { console.error('usage: kingmaker twin task <id> <taskId> <approve|edit|reject|defer|continue> [text]'); return 2; }
    const norm = normalizeTwinAction(action);
    if (norm.error) { console.error(`✗ ${norm.error}`); return 2; }
    const secret = readOwnerNonce(paths.runtimeHome);
    if (secret?.ok !== true) { console.log(`↳ read back, not done. A Project Twin task decision is the owner's word (console only): ${norm.action} ${taskId} on ${id}.`); return 2; }
    const body = twinTaskBody(norm.action, draft.length ? draft.join(' ') : null);
    if (process.stdin.isTTY === true) {
      if (!(await askOwner({ title: 'Project Twin', body: `${norm.action} task ${taskId} on ${id}?${draft.length ? `\n${draft.join(' ')}` : ''}` })).ok) { console.log('Cancelled.'); return 0; }
    }
    const r = await projectTwinTaskAction(port, id, taskId, body, { nonce: secret.value }).catch((error) => ({ ok: false, status: 0, error }));
    if (!r.ok) return fail(r);
    console.log(`Done (${norm.action}). ${r.json?.data?.noExternalSideEffect ? 'No external side effect.' : ''}`.trim());
    for (const line of backBurnerLines(r.json?.data ?? {})) console.log(line);
    return 0;
  }
  console.error('usage: kingmaker twin list | show <id> | back-burner <id> | export <id> | task <id> <taskId> <action> [text]');
  return 2;
}

/**
 * `kingmaker scan`: the inventory now (read-only, paced), the key names on this Mac, and with --find the online
 * search for tools for the gaps (typing --find is the owner's consent, kept for later scans). Never installs, never
 * imports a key: those wait for his yes at the console.
 */
async function cmdScan(args) {
  const paths = resolvePaths();
  const desk = createDeskOfDevice({ paths, port: null, nonce: null, say: async (line) => console.log(line), out: (line) => console.log(line) });
  const t0 = Date.now();
  await desk.runScan({ force: args.includes('--force') });
  if (args.includes('--find')) {
    // Typing --find is his consent to the online search (only app names leave), kept for later scans.
    desk.setConsent(true, 'typed');
    const r = await desk.runFind({});
    if (r?.stoppedFor) console.log(`(online search stopped: ${r.stoppedFor}; the next scan resumes it)`);
  }
  const now = desk.map();
  if (args.includes('--json')) { console.log(JSON.stringify(now, null, 2)); return 0; }
  for (const line of summaryLines(now)) console.log(line);
  for (const e of now?.keys?.entries ?? []) console.log(`  · key ${e.name} (${e.label}) in ${e.file}`);
  console.log(`(${Math.round((Date.now() - t0) / 100) / 10} s; map: ${desk.file})`);
  return 0;
}

function rssMb(pid) {
  try {
    const line = execFileSync('/usr/bin/top', ['-l', '1', '-pid', String(pid), '-stats', 'mem'], { encoding: 'utf8' }).trim().split('\n').at(-1).trim();
    const m = /^([\d.]+)([KMG])/['exec'](line);
    if (!m) return null;
    return Math.round(Number(m[1]) * (m[2] === 'G' ? 1024 : m[2] === 'K' ? 1 / 1024 : 1));
  } catch { return null; }
}

function childPids(pid) {
  try { return execFileSync('/usr/bin/pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number); } catch { return []; }
}

async function cmdStatus(args) {
  const paths = resolvePaths();
  const state = readDaemonState(paths);
  const port = resolvePort(args, paths);
  const h = await health(port).catch(() => null);
  console.log(`runtime  ${h?.ok ? `up on 127.0.0.1:${port}` : `not answering on 127.0.0.1:${port}`}`);
  if (state && pidAlive(state.pid)) {
    const tree = [state.pid, ...childPids(state.pid)];
    for (const p of [...tree]) tree.push(...childPids(p));
    const total = [...new Set(tree)].reduce((n, p) => n + (rssMb(p) ?? 0), 0);
    console.log(`process  pid ${state.pid}, started ${state.startedAt}, ${total} MB across ${new Set(tree).size} processes (incl. compressed)`);
  } else console.log('process  no Kingmaker running from this profile');
  if (h?.ok) {
    const c = await controlStatus(port).catch(() => null);
    const p = await pendingProposals(port).catch(() => null);
    const cd = c?.json?.data ?? {};
    console.log(`control  armed=${cd.armed ?? '?'} enforced=${cd.enforced ?? '?'} this shell=${cd.principal?.kind ?? '?'} (approvals only at the kingmaker start terminal)`);
    const list = p?.json?.data?.proposals ?? [];
    console.log(`waiting  ${Array.isArray(list) ? list.length : 0} proposal(s)`);
  }
  return 0;
}

async function cmdStop() {
  const paths = resolvePaths();
  // The intentional stop, with wait-for-exit semantics (lib/resident-engine.mjs): SIGTERM the
  // launcher (its own shutdown stops its engine), a bounded grace, SIGKILL only past the grace,
  // and the daemon state cleared once the process is actually gone — a stop that returns while
  // Kingmaker still lives is not a stop. Only a process that is really Kingmaker is signalled
  // (a stale state file must never kill a reused pid): the ps check below is that proof.
  const result = await stopResidentEngine({
    paths,
    verify: async (pid) => {
      let command = '';
      try { command = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }); } catch { return false; }
      return command.includes(fileURLToPath(import.meta.url)) || /(?:sol-ghost|kingmaker)[^/\\]*[/\\]lib[/\\]cli\.mjs/i.test(command);
    },
  });
  if (result.pid == null || /already gone/.test(result.reason ?? '')) { console.log('No Kingmaker is running.'); return 0; }
  if (result.stopped) {
    console.log(result.escalated ? `Kingmaker (pid ${result.pid}) ignored the stop and was forced down.` : `Stopped Kingmaker (pid ${result.pid}).`);
    return 0;
  }
  if (/not Kingmaker/.test(result.reason ?? '')) { console.log(`pid ${result.pid} is not Kingmaker; clearing the stale state file.`); return 0; }
  console.error(`✗ ${result.reason}`);
  return 1;
}

async function cmdBackground(args) {
  const action = String(args[0] || 'status').toLowerCase();
  const result = await runBackgroundCommand(action);
  const line = describeBackground(result);
  (result.ok ? console.log : console.error)(line);
  if (result.ok && action === 'disable') await cmdStop();
  return result.ok ? 0 : 1;
}

async function cmdDoctor() {
  const paths = resolvePaths();
  const rows = [];
  const check = (ok, label, fix) => rows.push(`${ok ? '✓' : '✗'} ${label}${ok || !fix ? '' : `\n    → ${fix}`}`);
  let build = null;
  try { build = JSON.parse(readFileSync(paths.buildStamp, 'utf8')); } catch { /* missing */ }
  if (paths.runtimeSource === 'fork') {
    let from = null;
    try { from = JSON.parse(readFileSync(join(paths.fork.root, 'IMPORTED_FROM.json'), 'utf8')); } catch { /* none */ }
    check(true, `the engine's source in this checkout (import ${from?.sha?.slice(0, 9) ?? '?'}, UI stripped)`);
    check(paths.forkInstalled, 'server dependencies installed', `npm ci --prefix ${paths.fork.root}/server`);
    check(existsSync(join(paths.resources, 'voice-runtime')), `native runtimes (voice, guardrails) from ${paths.resources}`, 'Install Kingmaker.app once, or set SOL_GHOST_RESOURCES to a built Resources folder.');
  } else {
    const runtimeLabel = paths.runtimeSource === 'bundle' ? `Kingmaker's engine inside ${paths.app} (no other app needed)` : `engine runtime borrowed from ${paths.app}`;
    check(existsSync(paths.binary), `${runtimeLabel}${build ? ` (build ${build.buildId}, ${build.builtAt})` : ''}`, paths.runtimeSource === 'bundle' ? 'Rebuild Kingmaker.app (the engine build).' : 'Use the built Kingmaker.app (the engine build), or install the desktop app.');
    check(existsSync(paths.headlessEntry), 'headless launcher inside the runtime', 'Rebuild it from the engine\'s current source (desktop/headless-server.mjs).');
  }
  rows.push(`· data: ${paths.runtimeHome}${paths.sharesDesktopData ? " (SHARED with the window app: opt-in; never both at once)" : " (Kingmaker's own; the window app's data is never written)"}`);
  const ghost = findGhostBinary();
  const horusBin = findPeekabooBinary();
  const handsKind = selectHands({ env: process.env, ghostBin: ghost, peekabooBin: horusBin });
  if (handsKind === 'peekaboo') {
    // Hands of Horus is Peekaboo (github.com/openclaw/Peekaboo, MIT): its own permission report, from its Bridge.
    const [info, perms] = await Promise.all([peekabooInfo(horusBin), peekabooPermissions(horusBin)]);
    const fix = perms.accessibility === 'unavailable' ? 'brew install openclaw/tap/peekaboo' : 'System Settings ▸ Privacy & Security ▸ Accessibility and Screen Recording: allow the Bridge entry, then check: peekaboo permissions status';
    check(Boolean(horusBin) && perms.accessibility === 'granted', `hands: ${HANDS_NAMES.peekaboo}${info.version ? ` ${info.version}` : ''}${horusBin ? ` (${horusBin})` : ''}${info.toolCount ? `, ${info.toolCount} tools` : ''} — Accessibility ${perms.accessibility}, Screen Recording ${perms.screen}`, fix);
    rows.push(`· ghost-os: ${ghost ? `installed (${ghost}), standing by (SOLOMON_MAC_HANDS=ghost switches to it)` : 'not installed (not needed)'}`);
  } else {
    check(Boolean(ghost), `ghost-os${ghost ? ` (${ghost})` : ''}`, 'brew install ghostwright/ghost-os/ghost-os && ghost setup   (grants Accessibility)');
    rows.push(`· ${HANDS_NAMES.peekaboo}: ${horusBin ? `installed (${horusBin}), not selected (SOLOMON_MAC_HANDS=${process.env.SOLOMON_MAC_HANDS})` : 'not installed (brew install openclaw/tap/peekaboo); ghost-os is the hands'}`);
  }
  check(await ollamaUp(), 'Ollama answering on :11434', 'brew services start ollama');
  // Every model host (this Mac's Ollama and any the owner added): answering, version, what is loaded and whose,
  // the key rule, and room left in the model folder. A value that could not be read says so; none is guessed.
  { const m = await import('./model-hosts-cli.mjs');
    const seat = reflexSeatPlan({ measured: measuredMemory(), env: process.env });
    const report = await m.modelHostDoctor({ stateDir: paths.state, pinned: seat.active && seat.model ? [seat.model] : [] }).catch((e) => ({ rows: [{ ok: null, text: `model hosts: unavailable (${e.message})` }] }));
    // This Mac's own Ollama is already the line above; its "not answering" row would say the same thing twice.
    rows.push(...m.doctorLines(report.rows.filter((r) => !(r.ok === false && /^model host this-mac /.test(r.text))))); }
  rows.push(`· ${modelsLine(abliteratedModelEnv(await ollamaModels()))}`);
  { const seatPlan = reflexSeatPlan({ measured: measuredMemory(), env: process.env, installed: await ollamaModels() }); rows.push(`· ${reflexSeatLine(seatPlan)}`); }
  check(resolveVoiceTranscription(paths.voice).engine!=='unavailable', 'bundled local transcription + model', 'Rebuild Kingmaker.app (voice-runtime is part of the bundle).');
  check(existsSync('/opt/homebrew/bin/sox') || existsSync('/opt/homebrew/bin/ffmpeg'), 'microphone capture tool (sox or ffmpeg)', 'brew install sox');
  const install = readInstallConfig(paths.state);
  const desktopWakeWords = install.cemented ? [] : readWakePhrases(paths.voice.wakeKeywords);
  const wake = wakeSetup({ install, env: process.env, spotter: desktopWakeWords });
  rows.push(`✓ ${wakeWordLine(install, wake).replace(/^Wake word/, 'wake word')}${desktopWakeWords.length ? ` Your desktop wake word "${desktopWakeWords[0]}" wakes it too.` : ''} (starts asleep)`);
  const voiceMode = resolveVoiceAuthority(process.env, savedVoiceAuthority(paths));
  rows.push(`· voice authority: ${VOICE_MODE_LINES[voiceMode]}`);
  const ownerVoice = await openOwnerVoice({ paths, attestationKeyHex: undefined }).catch(() => null);
  const ownerStatus = ownerVoice ? ownerVoice.ov.status() : null;
  ownerVoice?.dispose();
  if (voiceMode === 'verified') check(ownerStatus?.enrolled === true, ownerVoiceLine(ownerStatus).replace(/^Owner voice: /, 'owner voice: '), ownerStatus?.sealing === 'unavailable' ? 'Unlock your login Keychain, then: kingmaker enroll' : 'kingmaker enroll   (typed at a terminal, with Kingmaker quit)');
  else rows.push(`· voiceprint: ${ownerStatus?.enrolled ? `enrolled (${ownerStatus.sampleCount} samples), used only by: kingmaker voice verified` : 'not enrolled (only the verified mode uses one)'}`);
  const chrome = await syncChromeConnector(paths).catch((e) => ({ status: { state: 'error' }, line: `Chrome connector: ${e.message}` }));
  check(!['not-set-up', 'missing', 'error'].includes(chrome.status?.state), chrome.line.replace(/^Chrome connector: /, 'Chrome connector: '), 'kingmaker chrome   (then Load unpacked once in chrome://extensions)');
  // The ArtCraft apps, as the engine will look for them from the environment Kingmaker starts it with.
  // Kingmaker's own files, all of them, against the list the release carries (lib/payload.mjs).
  { const r = checkPayload(fileURLToPath(new URL('..', import.meta.url)), { deep: true });
    check(r.ok, r.listed ? `Kingmaker's files: all ${r.checked} as released` : `Kingmaker's files: a checkout (its ${r.checked} essential files are here)`, payloadProblem(r) ?? ''); }
  rows.push(...craftDoctorLines(await craftDoctor(paths)));
  { const installed = listAddons({ root: addonsDir(paths) }).map((a) => `${a.id} ${a.version}`); rows.push(`· add-ons: ${installed.length ? installed.join(', ') : 'none installed (the free edition)'}${ronin ? '; Ronin office loaded' : ''}`); }
  rows.push(...deviceDoctorLines(readDeviceMap(deviceMapPath(paths), undefined, ronin?.activeCrmLock(paths) ?? null)));
  const blockers = await startBlockers(paths, DEFAULT_PORT);
  const running = readDaemonState(paths);
  check(blockers.length === 0 || (running && pidAlive(running.pid)), running && pidAlive(running.pid) ? `Kingmaker running (pid ${running.pid})` : 'free to start', blockers.join('\n    → '));
  try {
    const swap = execFileSync('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }).trim();
    const free = execFileSync('/usr/bin/memory_pressure', [], { encoding: 'utf8' }).trim().split('\n').at(-1);
    rows.push(`· memory: ${free.replace('System-wide memory free percentage:', 'free')} · swap ${swap.replace(/\s+\(encrypted\)/, '')}`);
  } catch { /* informational */ }
  // The scorecard: how many checks pass, counted from the lines above. Information lines (·) are not checks.
  { const { scorecardLine } = await import('./model-hosts-cli.mjs'); const line = scorecardLine(rows.flatMap((r) => String(r).split('\n'))); if (line) rows.push('', line); }
  console.log(rows.join('\n'));
  return 0;
}

/** The CLI (lib/kingmaker.mjs, the entry, checks the payload first and then calls this). */
/**
 * `kingmaker library list` — the Brain Library access layer's caller (FIX-G: the
 * construction that did not exist; the access layer was built and tested but no
 * production code ever built it). Sources are the bundled catalog floor plus —
 * unless KINGMAKER_LIBRARY_REMOTE=off — the repo-streamed intelligence lanes
 * merged over them (lib/brain-library-repo.mjs); the resident store, stream cache
 * and mode store live under the install state dir (<state>/library/). Read-only:
 * listing downloads nothing and conducts nothing — streaming happens per read,
 * and a resident exists only where a download was asked for.
 */
async function cmdLibraryAccess(paths, args) {
  const verb = args[0] ?? 'list';
  if (verb === 'connect') {
    const { connectSettings } = await import('./brain-gateway.mjs');
    try { console.log(connectSettings(args[1])); return 0; } catch (error) { console.error(error.message); return 2; }
  }
  if (verb === 'apply') { const { cmdApply } = await import('./bliterate.mjs'); return cmdApply(args.slice(1), { state: paths.state }); }
  const cli = await import('./brain-cli.mjs'), typed = cli.CLI_VERBS.includes(verb); let said = null;
  if (typed) { try { said = cli.parseLibraryArgs(args.slice(1)); } catch (error) { console.error(`✗ ${error.message}`); return 2; } }
  if (!typed && !['list', 'serve', 'mcp'].includes(verb)) { console.error('usage: kingmaker library list | apply bliterate MODEL | search "words" | read ID | ask "question" [--model NAME] | chat [--model NAME] | serve [--upstream URL] [--port N] [--host ADDRESS] [--knowledge DIR] [--plain] | mcp [--knowledge DIR] | connect hermes|openai|mcp'); return 2; }
  const storeDir = join(paths.state, 'library', 'store');
  const cacheDir = join(paths.state, 'library', 'cache');
  mkdirSync(storeDir, { recursive: true }); mkdirSync(cacheDir, { recursive: true });
  const remoteOn = libraryRemoteEnabled();
  const sources = await buildCatalogSources({ remote: remoteOn ? true : null });
  const access = createBrainLibraryAccess({ sources, storeDir, cacheDir, stateDir: paths.state });
  if (typed || verb === 'mcp' || verb === 'serve') {
    const g = await import('./brain-gateway.mjs');
    const opt = (name) => { if (said) return said.opts[name.slice(2)] ?? null; const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
    // The large knowledge library, where this install has one (or where --knowledge says it is).
    const installedKnowledge = paths.runtimeHome ? join(paths.runtimeHome, 'data', 'knowledge', 'index') : null;
    const knowledgeDir = opt('--knowledge') ?? process.env.SOLOMON_INDEX_DIR ?? (installedKnowledge && existsSync(installedKnowledge) ? installedKnowledge : null);
    let shards = null;
    if (knowledgeDir) {
      const { createShardSearch } = await import('./brain-shards.mjs'); shards = createShardSearch(knowledgeDir);
      try { console.error(`Knowledge library: ${shards.fields().length} field(s) in ${knowledgeDir}`); } catch (error) { console.error(`✗ The knowledge library cannot be read: ${error.message}`); return 1; }
    }
    const recall = g.createLibraryRecall(access, { shards, log: (line) => console.error(line) });
    if (verb === 'mcp') { await g.serveLibraryMcp(recall); return 0; } // stdout carries only MCP messages
    try {
      const server = async () => {
        const at = opt('--upstream') ? { name: 'your model server', url: g.upstreamUrl(opt('--upstream')) } : await g.findLocalServer();
        if (!at) throw new Error('No model server is running here (looked for Ollama, LM Studio, llama.cpp and vLLM). Start one, or name it with --upstream http://host:port/v1');
        return at;
      };
      if (typed) return await cli.runLibraryCli(verb, said, { recall, server: async () => (await server()).url, key: process.env.KINGMAKER_UPSTREAM_KEY || null });
      const found = await server();
      const gateway = g.createBrainGateway({ upstream: found.url, recall: args.includes('--plain') ? null : recall,
        token: process.env.KINGMAKER_LIBRARY_TOKEN || null, upstreamKey: process.env.KINGMAKER_UPSTREAM_KEY || null, log: (line) => console.error(line) });
      const url = await gateway.listen({ port: Number(opt('--port') ?? g.GATEWAY_PORT), host: opt('--host') ?? '127.0.0.1' });
      console.log(`Brain Library is at ${url} → ${found.name} (${found.url})\nSettings for an agent: kingmaker library connect hermes | openai | mcp\nCtrl-C stops it.`);
      await new Promise((stop) => { process.once('SIGINT', stop); process.once('SIGTERM', stop); });
      await gateway.close(); return 0;
    } catch (error) { console.error(`✗ ${error.message}`); return 1; } finally { shards?.close(); }
  }
  if (sources.remoteError) console.log(`Brain Library repo unreachable (${sources.remoteError.message}) — showing the bundled floor.`);
  const items = await access.listItems();
  for (const it of items) {
    console.log(`${it.id} — ${it.name} · ${it.kind} · ${it.size} bytes · ${it.mode}${it.resident ? ` · resident (${it.residentBytes} bytes, ${it.verified ? 'verified' : 'UNVERIFIED'})` : ''}`);
  }
  { const { madeHere } = await import('./bliterate.mjs'); for (const m of await madeHere(paths.state)) console.log(`${m.tag} — made here by the Bliterator from ${m.base} · ${m.dir}`); }
  console.log(`${items.length} item(s). Remote intelligence: ${remoteOn ? 'on' : 'off (bundled catalog)'}.`);
  return 0;
}

export async function main(argv, { resolverLauncher, closeResolverSession } = {}) {
  const [cmd, ...args] = argv;
  if (cmd === 'resolver-intake') {
    const [linked, parent] = args;
    const { lstat, mkdtemp, realpath } = await import('node:fs/promises');
    const requested = process.env.KINGMAKER_RESOLVER_RESTART_PROFILE;
    let runtimeHome;
    if (requested && resolverLauncher) {
      const resolved = await realpath(requested);
      const info = await lstat(requested);
      if (!/^\/private\/tmp\/km-resolver-restart-[a-zA-Z0-9]+$/.test(resolved) ||
          !info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
        throw Error('MEDIA_RESOLVER_RESTART_PROFILE_REFUSED');
      }
      runtimeHome = resolved;
    } else {
      runtimeHome = await mkdtemp(join(parent, 'resolver-intake-'));
    }
    const result = await intakeDemonstration({
      reference: { linked, sourceKind: 'instruction' },
      runtimeHome, state: runtimeHome, resources: join(dirname(fileURLToPath(import.meta.url)), '..', '..'),
      resolverLauncher,
    });
    console.log(JSON.stringify(result));
    return result.state === 'failed-intake' ? 1 : 0;
  }
  if (cmd === 'node') return (await import('./node-inventory-cli.mjs')).cmdNodeInventory(args);
  if (cmd === 'provider') return (await import('./optional-cloud-provider.mjs')).cmdProvider(args);
  if (cmd === 'helper') return (await import('./freebuff-helper.mjs')).cmdHelper(args);
  if (cmd === 'intigriti') return (await import('./intigriti.mjs')).cmdIntigriti(args);
  if (cmd === 'protect-output') return (await import('./protect-output-cli.mjs')).cmdProtectOutput(args);
  if (cmd === 'translate' && (args.includes('--mac-compatible') || args[0] === '--inspect-compatibility')) return (await import('./platform-compatibility.mjs')).cmdCompatibilityTranslation(args);
  // Explicit isolated native creation must not activate add-ons or resolve live state.
  if (cmd === 'asset-download') return (await import('./asset-library-cli.mjs')).cmdAssetDownload(args);
  if (cmd === 'native-create') return (await import('./native-creation-cli.mjs')).cmdNativeCreate(args);
  if (cmd === 'blender-film') return (await import('./blender-film-cli.mjs')).cmdBlenderFilm(args);
  // Add-ons first, from the Mac's own state, so an add-on's profile (its own state, runtime and port) is in place before
  // any command resolves its paths. Not for `addons` itself (installing never runs add-on code first) or `version`.
  if (!['addons', 'version', '--version', 'studio'].includes(cmd)) {
    const base = resolvePaths();
    addonRoot = join(base.state, 'addons');
    await ensureAddons(base, { live: true });
  }
  // The Ronin office's own profile, when the add-on set one; never over an explicit isolated run (a runtime home with no
  // state of its own), which must keep its own data, logs and daemon record.
  if (!isolatedRun(process.env)) ronin?.applyActiveAppProfile(process.env);
  if (ronin) extendVocabulary(ronin.VOCABULARY);   // its people and products, so whisper hears them right
  switch (cmd) {
    case 'studio': return runStudioBindCommand(args, { state: resolvePaths().state });
    case 'start': return cmdStart(args, resolverLauncher, closeResolverSession);
    case 'enroll': return cmdEnroll(args);
    case 'voice': return cmdVoice(args);
    case 'say': return cmdSay(args);
    case 'job': return cmdJob(args);
    case 'update': return cmdUpdate(args);
    case 'phone': return cmdPhone(args);
    case 'call': return cmdCall(args);
    case 'version': console.log(runningVersion()); return 0;
    // Speak a line in the reply voice (Kokoro, else `say`), no turn: hear the voice after an install or update.
    case 'speak': { await speak(args.filter((x) => !x.startsWith('--')).join(' ') || 'Kingmaker is speaking with its own voice.').done; return 0; }
    // "Hey Siri, wake Kingmaker": build + sign the Shortcut and open it so Shortcuts asks to add it.
    case 'siri': return import('./siri.mjs').then(async ({ installSiriShortcut, SIRI_SHORTCUT_NAME }) => {
      try {
        await installSiriShortcut();
        console.log(`Shortcuts is asking to add "${SIRI_SHORTCUT_NAME}". Click Add Shortcut, then say "Hey Siri, ${SIRI_SHORTCUT_NAME}". (Siri must be on: System Settings → Apple Intelligence & Siri.)`);
        return 0;
      } catch (error) { console.error(`✗ ${error.message}`); return 1; }
    });
    // The same link Siri's "Wake Ghost" shortcut opens: launches Kingmaker.app if needed, else wakes it.
    // A Mac still on the old Sol Ghost.app registers only solghost://, so that is tried when kingmaker:// has no app.
    // The first-run tour again (lib/first-run.mjs): shown in the bar now, or at the next start.
    case 'tour': { console.log(await tourCommand(resolvePaths().state)); return 0; }
    case 'onboarding': {
      const state = resolvePaths().state;
      const info = findOnboardingServer(state);
      const st = onboardingStatus(state, { skip: onboardingSkip(process.env) });
      const mail = resolveMailTransport(process.env);
      if (args.includes('--json')) console.log(JSON.stringify({ ...st, transport: mail.mode, url: info ? `${info.url}/onboarding` : null }));
      else {
        console.log(st.complete ? `Onboarding complete for ${st.email}.` : 'Onboarding is needed: enter your email in the Kingmaker window.');
        console.log(`Mail transport: ${mail.mode}${mail.mode === 'outbox' ? ' (local outbox; set RESEND_API_KEY or SMTP_* for live delivery)' : ''}`);
        if (info) console.log(`Window: ${info.url}/onboarding`);
      }
      return 0;
    }
    case 'mesh': {
      console.log('The Ronin Launcher hosts the mesh. Kingmaker has no Launcher mesh connection yet.');
      return 0;
    }
    case 'wake': return new Promise((resolve) => execFile('/usr/bin/open', [WAKE_LINK], (error) => {
      if (!error) return resolve(0);
      execFile('/usr/bin/open', [LEGACY_WAKE_LINK], (legacyError) => { if (legacyError) console.error(`✗ ${error.message}`); resolve(legacyError ? 1 : 0); });
    }));
    case 'background': return cmdBackground(args);
    case 'floor': return (await import('./meeting-cli.mjs')).cmdMeeting(args, { command: addonCommands.get('floor') });
    case 'meeting': if (args[0] === 'join') return (await import('./meeting-cli.mjs')).cmdMeeting(args, { command: addonCommands.get('floor') }); return import('./meeting.mjs').then(({ setMeetingHold, clearMeetingHold, meetingHold }) => {
      // The owner's call comes first: pause paced background work (never kill it) until `off` or the hold expires.
      const paths = resolvePaths(process.env);
      const [verb = 'status', minutes] = args;
      if (verb === 'on') {
        let h;
        try { h = setMeetingHold(paths, { minutes: minutes ?? undefined }); } catch (error) { console.log(`✗ ${error.message}`); return 2; }
        console.log(`Meeting hold on until ${h.until}: background work is paused, nothing is killed.`); return 0;
      }
      if (verb === 'off') { clearMeetingHold(paths); console.log('Meeting hold off: background work resumes gently.'); return 0; }
      console.log(JSON.stringify(meetingHold(paths), null, 2)); return 0;
    });
    case 'office': case 'crm-lock': case 'pair': case 'owner-call': case 'text-watch':
      await ensureAddons(resolvePaths());
      if (!ronin) { console.error(roninOnly(`kingmaker ${cmd}`)); return 2; }
      return ronin.roninCommand(cmd, args, { resolvePaths, readDaemonState, pidAlive, readAnswer, readHidden, runningVersion, DEFAULT_PORT });
    case 'key': case 'keys': return cmdKey(args);
    case 'iphone': await ensureAddons(resolvePaths()); return import('./iphone-cli.mjs').then(({ cmdIphone }) => cmdIphone(args, { paths: resolvePaths() }));
    case 'mcp': {
      const paths = resolvePaths();
      await serveStdio({ port: resolvePort(args, paths), version: VERSION, inbox: craftInboxDir(paths), mapFile: deviceMapPath(paths), iphone: createBridge({ stateDir: iphoneDir(paths) }), stateDir: paths.state });
      return 0;
    }
    case 'models': return cmdModels(args);
    case 'library': return cmdLibraryAccess(resolvePaths(), args);
    case 'translate': return cmdTranslate(args);
    case 'retain-twins':
    case 'twin-retention-readback': {
      const readback = cmd === 'twin-retention-readback';
      if (readback ? args.length !== 0 : (args.length < 1 || args.length > 5)) throw Error('TWIN_RETENTION_ARGUMENTS_INVALID');
      return (await import('./twin-retention.mjs')).cmdTwinRetention({ ids: args, state: resolvePaths().state, readback });
    }
    case 'accept-twin-egress': {
      if (args.length !== 1) throw Error('usage: kingmaker accept-twin-egress <method-id>');
      const { acceptTwinEgressReport } = await import('./twin-retention.mjs');
      const receipt = await acceptTwinEgressReport({ id: args[0], state: resolvePaths().state });
      console.log(JSON.stringify(receipt));
      return receipt.accepted ? 0 : 1;
    }
    case 'absorb-twin': return (await import('./twin-absorption.mjs')).cmdAbsorbTwin(args, resolvePaths().state);
    case 'distill': {
      const request = distillRequest('distill ' + args.join(' '));
      if (!request || request.error) throw Error(request?.error || 'usage: kingmaker distill <source URL> [to <task>]');
      if (request.kind === 'demonstration') throw Error('Use Distill <YouTube URL> in the Kingmaker panel so the watch pane can capture evidence.');
      const { state, runtimeHome, resources } = resolvePaths();
      const result = await distillSource({ request, state, runtimeHome, resources });
      const { scan, ...receipt } = result;
      console.log(JSON.stringify(receipt));
      return ['checked', 'acquired'].includes(result.status) ? 0 : 1;
    }
    case 'distill-watch': {
      if (args.length !== 1) throw Error('usage: kingmaker distill-watch <captured-watch-id>');
      const { state, runtimeHome, resources } = resolvePaths();
      const result = await intakeDemonstration({
        reference: { compactWatchId: args[0], replay: true }, state, runtimeHome, resources,
      });
      console.log(JSON.stringify(result));
      return result.state === 'acquired' || (result.state === 'hardware-gated' && result.methodPath) ? 0 : 1;
    }
    case 'distill-pair': {
      if (args.length !== 2) throw Error('usage: kingmaker distill-pair <video-receipt> <repo-receipt>');
      const { state, runtimeHome } = resolvePaths();
      const { readDistillationPairInputs, pairDistilledMethods } = await import('./distillation-pairing.mjs');
      const { video, repository } = await readDistillationPairInputs({ paths: args, runtimeHome });
      const directory = join(runtimeHome, 'data', 'artifacts');
      const result = await pairDistilledMethods({ video, repository, state, directory });
      console.log(JSON.stringify(result));
      return result.status === 'acquired' ? 0 : 1;
    }
    case 'scan-openmontage-egress': {
      if (args.length !== 1) throw Error('usage: kingmaker scan-openmontage-egress <absolute-repository-path>');
      const { state, runtimeHome } = resolvePaths();
      const { scanOpenMontageEgress } = await import('./openmontage-egress.mjs');
      const { output, verdict, counts } = await scanOpenMontageEgress({ repository: args[0], state, runtimeHome });
      console.log(JSON.stringify({ output, verdict, counts }));
      return verdict === 'pass' ? 0 : 1;
    }
    case 'render': return (await import('./render-cli.mjs')).cmdRender(args);
    case 'fix': return (await import('./bug-cli.mjs')).cmdFix(args);
    case 'ask': return (await import('./method-cli.mjs')).cmdAsk(args);
    case 'method': return (await import('./method-cli.mjs')).cmdMethod(args);
    case 'device': return (await import('./method-cli.mjs')).cmdDevice(args);
    case 'storage': return (await import('./storage-cli.mjs')).cmdStorage(args);
    case 'tools': {
      // Split by verb (owner ruling 2026-11-13, preserve both): the library verbs (library | list | pull) run the Brain Library tools command; every other invocation runs the console device summary, exactly as main's own 'tools' case below does.
      if (args[0] === 'scan') return (await import('./method-cli.mjs')).cmdToolsScan(args.slice(1));
      if (args[0] === 'library' || args[0] === 'list' || args[0] === 'pull') return (await import('./bench-cli.mjs')).cmdToolsLibrary(resolvePaths(), args[0] === 'library' ? args.slice(1) : args);
      const p = resolvePaths(); await ensureAddons(p); for (const line of summaryLines(readDeviceMap(deviceMapPath(p), undefined, ronin?.activeCrmLock(p) ?? null))) console.log(line); console.log('Install one at the Kingmaker console ("install <name>", read back first), never from here.'); return 0;
    }
    case 'brain': {
      const paths = resolvePaths();
      const want = String(args[0] ?? '').toLowerCase();
      if (BRAINS.includes(want)) {
        saveBrainChoice(paths, want);
        const setup = want === 'grok' ? ' First install the official Grok Build CLI and run grok login once.'
          : want === 'freebuff' ? ' Set FREEBUFF_API_KEY to a Freebuff Developer API key (freebuff.com/account/api) before starting Kingmaker; this lane has no Mac or CRM tools.' : '';
        console.log(`Brain: ${want}.${setup} Restart Kingmaker (kingmaker stop, then start) to use it.`);
        return 0;
      }
      console.log(`Brain: ${resolveBrain(process.env, readBrainChoice(paths))}. Set it with: kingmaker brain claude | chatgpt | grok | freebuff | local (local = the local model, see kingmaker models)`);
      return 0;
    }
    case 'status': return cmdStatus(args);
    case 'stop': return cmdStop();
    case 'doctor': await ensureAddons(resolvePaths()); return cmdDoctor();
    // Docking: is a Ronin Launcher here, and is it a build Ronin Inc issued (lib/launcher-ledger.mjs)? Kingmaker runs
    // the same either way; this only reports. Exit 0 docked or no launcher at all, 1 a launcher it will not dock with.
    case 'launcher': {
      const { dockStatus } = await import('./launcher-ledger.mjs');
      const app = process.env.KINGMAKER_LAUNCHER_APP || '/Applications/Ronin Launcher.app';
      const s = dockStatus(app);
      if (args.includes('--json')) console.log(JSON.stringify({ app, ...s }));
      else console.log(`${s.why}${s.bundleSha256 ? `\nfingerprint ${s.bundleSha256}` : ''}`);
      return s.present && !s.docked ? 1 : 0;
    }
    case 'craft': return cmdCraft(args);
    case 'build': return cmdBuild(args);
    case 'research': return cmdResearch(args);
    case 'merchant': return cmdMerchant(args);
    case 'rd': return (await import('./rd-floor-cli.mjs')).cmdRd(args);
    case 'fabricate': case 'cad': return cmdFabricate(args);
    case 'twin': return cmdTwin(args);
    case 'markets': return import('./trading-agents-cli.mjs').then(({ cmdMarkets }) => cmdMarkets(args, { paths: resolvePaths(), runtimes: runtimesFor({ appRoot: join(resolvePaths().resources, '..', '..') }) }));
    // THE RONIN INSTALLER (lib/ronin-installer.mjs): a linked repo's latest release, never source, SHA-256-checked,
    // quarantined so Gatekeeper still checks it, read by REA, then into /Applications (a .pkg opens for the owner).
    case 'installer': {
      const [verb, target] = args;
      if (verb !== 'install' || !target || !parseRepo(target)) { console.error('usage: kingmaker installer install <owner/repo | https://github.com/owner/repo>'); return 2; }
      console.log(`Installing ${target}…`);
      const r = await installRepo(target, { log: () => {} });
      console.log(r.line);
      return r.ok ? 0 : 1;
    }
    case 'scan': return cmdScan(args);
    case 'tools': { const p = resolvePaths(); await ensureAddons(p); for (const line of summaryLines(readDeviceMap(deviceMapPath(p), undefined, ronin?.activeCrmLock(p) ?? null))) console.log(line); console.log('Install one at the Kingmaker console ("install <name>", read back first), never from here.'); return 0; }
    case 'chrome': {
      const r = await syncChromeConnector(resolvePaths(), { setup: true });
      if (r.created) console.log(`Set up. Now in Chrome: chrome://extensions → Developer mode → Load unpacked → ${r.created.folder}\n(extension id ${r.created.extensionId}; it talks to the engine on 127.0.0.1:3001, so keep Kingmaker on that port)`);
      console.log(r.line);
      return 0;
    }
    case 'settings': {
      // Kingmaker's settings are its own screen in the menu bar (connectors, keys, and what it may reach on this Mac). The
      // engine serves no web pages, and the CLI never drives the bar (no kingmaker:// link from here), so it says where.
      console.log("Kingmaker's settings are in the menu bar: click the logo, then the gear (or type /connectors in the bar).");
      return 0;
    }
    case '--version': case 'version': console.log(VERSION); return 0;
    case 'addons': {
      // install | list | remove, for the launcher and the owner. The entitlement for a paid install comes on STDIN.
      const paths = resolvePaths();
      const deps = addonDeps(paths);
      if (args[0] === 'install') {
        const piped = await readStdinText();
        if (piped) { try { deps.entitlement = JSON.parse(piped); } catch { console.error('addons install: the entitlement on stdin is not valid JSON.'); return 1; } }
      }
      const r = await dispatchAddons(args, deps);
      if (r.output) console.log(r.output);
      return r.ok ? 0 : (r.handled ? 1 : 2); // exit code the launcher reads: 0 installed, non-zero shown to the owner
    }
    default:
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').match(/(?:^\/\/.*\n)+/m)[0].trimEnd().split('\n').map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
      return cmd ? 2 : 0;
  }
}

function invokedDirectly() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).then((code) => { if (typeof code === 'number') process.exit(code); }, (error) => { console.error(error); process.exit(1); });
}
