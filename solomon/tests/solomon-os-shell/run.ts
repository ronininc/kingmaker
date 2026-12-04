import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const legacyShellPath = "app/src/components/SolomonOSShell.tsx";
const dashboardFoundationPath = "app/src/components/SolomonDashboardFoundation.tsx";
const appPath = "app/src/App.tsx";
const cssPath = "app/src/styles.css";

// Migrated to the North Star single-shell contract: the legacy mock SolomonOSShell
// (its own nav/voice/rail chrome) has been RETIRED, and SolomonDashboardFoundation
// is the one persistent shell. (Was: asserted the legacy shell file still existed.)
assert.ok(!existsSync(legacyShellPath), "retired mock SolomonOSShell must be removed (single-shell convergence)");
assert.ok(existsSync(dashboardFoundationPath), "SolomonDashboardFoundation is the one persistent shell");

const dashboardFoundation = readFileSync(dashboardFoundationPath, "utf8");
const app = readFileSync(appPath, "utf8");
const css = readFileSync(cssPath, "utf8");
const dashboardContent = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
const chatConsole = readFileSync("app/src/components/ChatConsole.tsx", "utf8");
const actionManifest = readFileSync("app/src/dashboard/solomonActionManifest.ts", "utf8");
const workspaceManifest = readFileSync("app/src/dashboard/solomonWorkspaceManifest.ts", "utf8");
const northStarFixtures = readFileSync("app/src/dashboard/northStarFixtures.ts", "utf8");
const projectTwinContext = readFileSync("app/src/dashboard/projectTwinContext.ts", "utf8");
const backBurner = readFileSync("app/src/dashboard/projectTwinBackBurner.ts", "utf8");
const buildTreeExplorer = readFileSync("app/src/dashboard/projectTwinBuildTree.ts", "utf8");
const api = readFileSync("app/src/lib/api.ts", "utf8");
const digitalTwinEngine = readFileSync("server/src/runtime/digital-twin-engine.ts", "utf8");
const projectTwinRoutes = readFileSync("server/src/routes/project-twins.ts", "utf8");
const voiceRuntimeRoute = readFileSync("server/src/routes/voice-runtime.ts", "utf8");
const nativeInternetPolicy = readFileSync("server/src/runtime/native-internet-policy.ts", "utf8");
const voiceStackContract = readFileSync("app/src/dashboard/voiceStackContract.ts", "utf8");
const voiceStackProof = readFileSync("scripts/solomon-voice-stack-proof.mjs", "utf8");
const voiceRuntimeAdapters = readFileSync("app/src/dashboard/voiceRuntimeAdapters.ts", "utf8");
const voiceRuntimeProof = readFileSync("scripts/solomon-voice-runtime-proof.mjs", "utf8");
const onlineRuntimeValidation = readFileSync("server/src/runtime/online-runtime-validation.ts", "utf8");
const connectivityRoute = readFileSync("server/src/routes/connectivity.ts", "utf8");
const voiceTranscriptProofRuntimeTest = readFileSync("tests/voice-transcript-proof/run.ts", "utf8");
const packageJson = readFileSync("package.json", "utf8");
const interfaceSnapshotReadme = readFileSync("docs/interface-snapshots/README.md", "utf8");
const interfaceSnapshotManifest = readFileSync("docs/interface-snapshots/interface-snapshot-manifest.json", "utf8");
const merchantOperationsCommand = readFileSync("app/src/dashboard/merchantOperationsCommand.ts", "utf8");
const cloverSnapshotDiff = readFileSync("server/src/connectors/clover-menu-snapshot-diff.ts", "utf8");

// The one shell (SolomonDashboardFoundation) owns the single nav + command bar.
for (const marker of ["solomon-sidebar", "NAV_ITEMS", "solomon-command-bar", "commandComposer"]) {
  assert.ok(dashboardFoundation.includes(marker), `the one shell must retain: ${marker}`);
}

for (const marker of [
  "SolomonDashboardFoundation",
  "solomon-app-frame",
  "Digital Twin intake",
  "Voice primary",
  "solomon-command-bar",
]) {
  assert.ok(dashboardFoundation.includes(marker), `dashboard foundation should retain marker: ${marker}`);
}

for (const navLabel of [
  "label: 'Home'",
  "label: 'Decision Console'",
  "label: 'Sanctum'",
  "label: 'Settings'",
]) {
  assert.ok(dashboardFoundation.includes(navLabel), `dashboard foundation should expose primary nav label: ${navLabel}`);
}
const primaryNav = dashboardFoundation.slice(dashboardFoundation.indexOf('const NAV_ITEMS'), dashboardFoundation.indexOf('const PROFILE'));
assert.ok(!primaryNav.includes("label: 'Explore'") && !primaryNav.includes("label: 'Titan'"), "engines and spatial renderers must not own primary navigation destinations");
assert.ok(app.includes("case 'explore':") && app.includes("case 'titan': return 'chat'"), "engine/spatial requests must converge on the Decision Console evidence surface");
assert.ok(dashboardFoundation.includes("Evidence / Observations"), "Evidence workspace should render as a truth-bounded Aug 2 workspace");
assert.ok(!dashboardFoundation.includes("Evidence Dashboard"), "Evidence should not use the old standalone dashboard claim");
assert.ok(dashboardFoundation.includes("PROJECT_TWIN_ACTIVE"), "CodeGen should advertise active PROJECT Twin route");
assert.ok(dashboardFoundation.includes("TWIN_DEFERRED"), "future Twin routes should remain deferred");


assert.ok(packageJson.includes("solomon:interface-screenshot-gallery") && packageJson.includes("solomon:interface-screenshot-gallery-proof"), "interface screenshot gallery command should be registered");
assert.ok(interfaceSnapshotReadme.includes("These screenshots are committed for GitHub PR visual review."), "docs/interface-snapshots README marker should include mandatory GitHub visual review copy");
assert.ok(interfaceSnapshotManifest.includes("solomon:interface-screenshot-gallery") && interfaceSnapshotManifest.includes("home-mission-center"), "screenshot manifest marker should exist");
assert.ok(interfaceSnapshotReadme.includes("They do not prove live connector access, Clover writes, Google writes, controlled-validation readiness, or public release readiness."), "screenshot gallery should preserve no readiness claim copy");
for (const selector of ["home-mission-center", "operations-command-center", "clover-validated-dry-run-diff", "voice-runtime-privacy", "settings-connectors", "history-or-evidence-workspace"]) {
  assert.ok(dashboardContent.includes(selector), `dashboard source should include screenshot selector marker: ${selector}`);
}

assert.ok(merchantOperationsCommand.includes("Clover validated menu snapshot"), "Clover validated menu snapshot label should be visible to the launch shell validation");
assert.ok(merchantOperationsCommand.includes("Donatita/chilaquiles/proteins diff marker") && cloverSnapshotDiff.includes("fixture-clover-item-chilaquiles") && cloverSnapshotDiff.includes("fixture-clover-modifier-group-proteins"), "Donatita chilaquiles/proteins dry-run diff marker should exist");
assert.ok(dashboardContent.includes("Google evidence can support merchant context, but Clover target state is validated only from a Clover snapshot."), "Google evidence boundary copy should render");
assert.ok(dashboardContent.includes("Validated dry-run diffs do not write to Clover and do not enable apply."), "validated dry-run no-write/no-apply copy should render");
assert.ok(dashboardContent.includes("Fixture snapshot validation proves resolver behavior only; live connector validation requires a real normalized Clover snapshot."), "fixture-only resolver behavior copy should render");
assert.ok(packageJson.includes("solomon:clover-validated-menu-snapshot-diff-proof"), "Clover validated menu snapshot diff proof script should be registered");

assert.ok(dashboardContent.includes("Personal Solomon Decision Console"), "Personal Solomon Decision Console label should render");
assert.ok(dashboardContent.includes("personal-solomon-decision-console"), "personal Solomon decision console selector should exist");
assert.ok(dashboardContent.includes("Hermes Voice Shell"), "Hermes voice shell copy should render");
assert.ok(dashboardContent.includes("Voice is an interface, not authority. Solomon governance remains the execution boundary."), "voice authority boundary copy should render");
assert.ok(dashboardContent.includes("Digital Twin render cards are UI summaries unless backed by runtime evidence."), "Digital Twin render-card boundary copy should render");
assert.ok(dashboardContent.includes("Risky actions remain proposal-only until explicit confirmation and audit are available."), "risky actions proposal-only copy should render");
assert.ok(packageJson.includes("solomon:personal-decision-console-proof"), "personal decision console proof script should be registered");
assert.ok(interfaceSnapshotManifest.includes("Personal Solomon Decision Console") && interfaceSnapshotManifest.includes("19-personal-solomon-decision-console.png"), "screenshot manifest should include personal decision console");
assert.ok(actionManifest.includes("openPersonalSolomonDecisionConsole") && actionManifest.includes("reviewHermesVoiceIntent"), "personal decision console actions should be manifest-backed");
assert.ok(dashboardContent.includes("Personal Console Runtime Bridge"), "Personal Console Runtime Bridge label should render");
assert.ok(dashboardContent.includes("runtime-bridge-source-cards"), "runtime bridge source card markers should render");
assert.ok(dashboardContent.includes("Unavailable sources are shown as unavailable/config-held instead of fabricated."), "no fabricated runtime state copy should render");
assert.ok(dashboardContent.includes("Live connector state is not claimed unless a governed connector read proves it."), "live connector state not claimed copy should render");
assert.ok(packageJson.includes("solomon:personal-console-runtime-bridge-proof") && packageJson.includes("test:personal-console-runtime-bridge"), "runtime bridge proof and test scripts should be registered");
assert.ok(dashboardContent.includes("North Star Completion Stack"), "North Star Completion Stack label should render");
for (const northStarSelector of ["north-star-completion-stack", "decision-twin-evidence-attachments", "hermes-transcript-review-controls", "codegen-app-creation-pipeline", "controlled-command-proposals", "connector-readiness-status", "release-demo-packet"]) {
  assert.ok(dashboardContent.includes(northStarSelector), `North Star selector should exist: ${northStarSelector}`);
}
for (const northStarCopy of [
  "North Star completion means private governed MVP completeness, not public SaaS readiness.",
  "Decision Twin attachments use EvidencePacket IDs when available and show unavailable/config-held state otherwise.",
  "Hermes transcript review requires editable transcript approval before governed submit.",
  "CodeGen app creation produces proposed files, tests, diffs, and PR checklists before any commit.",
  "Controlled commands remain proposal-only until explicit confirmation, audit, and rollback gates are satisfied.",
  "Connector readiness reports read-only/config-held status and does not imply writes.",
  "Release gates are visible; blocked gates are not hidden or rebranded as complete.",
]) {
  assert.ok(dashboardContent.includes(northStarCopy), `North Star copy should render: ${northStarCopy}`);
}
assert.ok(packageJson.includes("solomon:north-star-completion-stack-proof") && packageJson.includes("test:north-star-completion-stack"), "North Star completion proof and test scripts should be registered");
for (const northStarDoc of ["docs/NORTH_STAR_AUG2_STATUS.md", "docs/DEMO_SCRIPT.md", "docs/TRUTH_BOUNDARIES.md", "docs/RELEASE_GATES.md"]) {
  assert.ok(existsSync(northStarDoc), `North Star doc should exist: ${northStarDoc}`);
}
for (const requiredPersonalConsoleFile of [
  "app/src/dashboard/personalSolomonOperatorProfile.ts",
  "app/src/dashboard/hermesVoiceShell.ts",
  "app/src/dashboard/personalDecisionConsole.ts",
  "app/src/dashboard/personalConsoleRuntimeBridge.ts",
  "server/src/routes/personal-console.ts",
  "tests/personal-console-runtime-bridge/run.ts",
  "scripts/solomon-personal-decision-console-proof.mjs",
  "scripts/solomon-personal-console-runtime-bridge-proof.mjs",
]) {
  assert.ok(existsSync(requiredPersonalConsoleFile), `personal console PR 20 file should exist after conflict resolution: ${requiredPersonalConsoleFile}`);
}

assert.ok(dashboardContent.includes("buildHomeSourceObjects(data)") && dashboardContent.includes("solomon-source-card"), "dashboard controls should render live source objects as selectable cards");
assert.ok(dashboardContent.includes("setCategory") && dashboardContent.includes("setQuery"), "Mission Center controls should wire filters and search");
assert.ok(dashboardContent.includes("Set active planning panel") && dashboardContent.includes("Set active fabrication panel"), "Titan and Fabrication expanders should update active planning panels");
assert.ok(dashboardContent.includes("Send to governed runtime") && dashboardContent.includes("onRuntimePrompt?.(prompt.trim())"), "Operations prompt should route into the governed runtime callback");
assert.ok(dashboardContent.includes("selectedEvidence") && dashboardContent.includes("View source in Mission Center"), "Evidence cards should expose details without standalone Evidence nav");
assert.ok(dashboardContent.includes("api.uploadFile(tenantId, userId, file)") && dashboardContent.includes("loadHomeRuntimeReadiness") && dashboardContent.includes("CapabilityActionButton"), "Mission Center should expose governed upload and live native/connector/skill readiness through manifest-backed controls");
assert.ok(app.includes("onGovernedTurn={runGovernedTurn}"), "The global command environment should route into the canonical governed orb submit path");

assert.ok(nativeInternetPolicy.includes("NATIVE_DEVICE_INTERNET") && nativeInternetPolicy.includes("NO_EXTERNAL_LLM_TOKENS_REQUIRED"), "native internet boundary should declare no external LLM tokens required");
assert.ok(nativeInternetPolicy.includes("directLlmBrowsingAllowed: false") && nativeInternetPolicy.includes("Ronin Armored Egress"), "native internet boundary should deny direct LLM browsing and name Ronin Armored Egress");
assert.ok(nativeInternetPolicy.includes("voiceRequiresExternalProviderKey: false") && nativeInternetPolicy.includes("projectTwinRequiresExternalProviderKey: false") && nativeInternetPolicy.includes("backBurnerRequiresExternalProviderKey: false"), "voice, Project Twin, and Back Burner should not require external provider tokens");
assert.ok(onlineRuntimeValidation.includes("externalProviderConfigHoldDisclosure()") && onlineRuntimeValidation.includes("nativeInternetRetrieval"), "online validation should separate native internet proof from external provider config hold");
assert.ok(connectivityRoute.includes("NATIVE_INTERNET_BOUNDARY_CONTRACT") && connectivityRoute.includes("secretsPrinted: false"), "connectivity routes should expose safe native internet/provider boundary without secrets");
assert.ok(voiceStackContract.includes("VoiceTranscriptPacket") && voiceStackContract.includes("rawAudioStored: false") && voiceStackContract.includes("providerTokenRequired: false"), "voice stack contract should define transcript audit packet with no raw audio/provider token requirement");
assert.ok(voiceStackContract.includes("wakeDoesNotAutoExecute: true") && voiceStackContract.includes("typedAndVoiceConvergeAtGovernance: true"), "voice stack contract should prevent wake auto-execution and converge voice/typed paths at governance");
assert.ok(dashboardContent.includes("VoiceStackPrivacyPanel") && dashboardContent.includes("Voice changes the interface. It does not bypass governance."), "dashboard should render voice stack privacy panel with governance copy");
assert.ok(actionManifest.includes("armWakeWord") && actionManifest.includes("runVoiceStackProof") && actionManifest.includes("testRoninArmoredEgress"), "voice stack controls should be manifest-backed");
assert.ok(voiceStackProof.includes("VOICE_STACK_PROOF_PASS") && voiceStackProof.includes("directLlmBrowsingAllowed: false") && voiceStackProof.includes("provider env tokens absent"), "voice stack proof should check no-token privacy and no LLM browsing boundaries");
assert.ok(["VoiceCaptureAdapter", "VadAdapter", "SttAdapter", "TtsAdapter", "VoiceRuntimeAdapterStatus", "VoiceRuntimeProofResult"].every((term) => voiceRuntimeAdapters.includes(term)), "voice runtime adapter interfaces should exist");
assert.ok(voiceRuntimeAdapters.includes("rawAudioStored: false") && voiceRuntimeAdapters.includes("providerTokenRequired: false") && voiceRuntimeAdapters.includes("directLlmBrowsingAllowed: false") && voiceRuntimeAdapters.includes("hiddenInternetCallAllowed: false"), "voice runtime adapters should preserve no-token/no-audio/no-hidden-network boundaries");
assert.ok(voiceRuntimeAdapters.includes("createTranscriptPacket") && voiceRuntimeAdapters.includes("hashTranscriptForAudit") && voiceRuntimeAdapters.includes("route: 'ChatConsole.handleSend'"), "STT adapter should create a transcript packet and converge at governed ChatConsole submit");
assert.ok(voiceRuntimeAdapters.includes("autoExecute: false") && voiceRuntimeAdapters.includes("commandExecutionAllowed: false") && voiceRuntimeAdapters.includes("cloudDefault: false") && voiceRuntimeAdapters.includes("cloudProviderState: 'CONFIG_HOLD'"), "wake/VAD should not auto-execute and cloud STT/TTS should not be defaults");
assert.ok(dashboardContent.includes("Voice Runtime / Privacy") && dashboardContent.includes("Capture adapter") && dashboardContent.includes("STT adapter") && dashboardContent.includes("runVoiceRuntimeProof"), "dashboard should render voice runtime adapter status and proof action");
assert.ok(dashboardContent.includes("Rejected voice proof packets are counted for audit diagnostics only") && dashboardContent.includes("malformed payload bodies are not stored"), "voice runtime panel should disclose aggregate-only rejection diagnostics");
assert.ok(dashboardContent.includes("Rejected packets do not mutate Project Twin activity and do not create Project Twins") && voiceRuntimeAdapters.includes("governed submit path unchanged"), "voice runtime panel should preserve Project Twin and governed submit boundaries");
assert.ok(dashboardContent.includes("api.getVoiceTranscriptProofDiagnostics") && dashboardContent.includes("formatVoiceProofRejectionDiagnostics"), "voice runtime panel should consume live diagnostics helper");
assert.ok(voiceRuntimeAdapters.includes("Voice proof rejection diagnostics are not exposed by this runtime surface."), "voice diagnostics adapter should expose truthful unavailable state");
assert.ok(actionManifest.includes("runVoiceRuntimeProof") && voiceRuntimeProof.includes("VOICE_RUNTIME_PROOF_PASS") && voiceRuntimeProof.includes("voice and typed paths converge at governance"), "voice runtime proof should be registered and assert governed convergence");
assert.ok(voiceRuntimeAdapters.includes("VoiceTranscriptProofPacket") && voiceRuntimeAdapters.includes("transcriptSource") && voiceRuntimeAdapters.includes("captureAdapterStatus") && voiceRuntimeAdapters.includes("noAutoExecution: true"), "voice runtime should define persisted transcript proof packet fields");
assert.ok(voiceRuntimeAdapters.includes("noHiddenInternetCall: true") && voiceRuntimeAdapters.includes("directLlmBrowsingAllowed: false") && voiceRuntimeAdapters.includes("providerTokenRequired: false"), "voice transcript proof packet should preserve no-token/no-hidden-network boundaries");
assert.ok(chatConsole.includes("createVoiceTranscriptProofPacket") && chatConsole.includes("api.persistVoiceTranscriptProof") && api.includes("persistVoiceTranscriptProof"), "governed voice submit should persist transcript proof metadata through API client");
assert.ok(voiceRuntimeRoute.includes("VOICE_TRANSCRIPT_GOVERNED_SUBMIT") && voiceRuntimeRoute.includes("recordDigitalTwinProjectActivity") && voiceRuntimeRoute.includes("rawAudioStored: false"), "voice runtime route should attach proof packet to audit/activity without raw audio");
assert.ok(dashboardContent.includes("Voice transcript proof is attached to governance/audit metadata. Raw audio is discarded by default."), "voice runtime panel should disclose audit attachment and raw audio discard policy");
assert.ok(voiceRuntimeProof.includes("transcript proof packet exists") && voiceRuntimeProof.includes("Project Twin activity attachment is represented or truthfully unavailable"), "voice runtime proof should cover transcript persistence and Project Twin attachment");

assert.ok(app.includes("activeProjectTwin") && app.includes("setActiveProjectTwin(projectTwinContextFromDecision(result, command))"), "governed orb prompt results should update the active Project Twin surface");
assert.ok(chatConsole.includes("onProjectTwinUpdate") && chatConsole.includes("projectTwinContextFromDecision(decision, userQuery)"), "ChatConsole governed submit path should hand Project Twin metadata to the shell");
assert.ok(api.includes("listProjectTwins") && api.includes("/project-twins"), "existing Project Twin API route should be used for shell restore/load context");
assert.ok(projectTwinContext.includes("Runtime response received through governed path, but no active Project Twin returned."), "no active Twin adapter should disclose governed response without Project Twin metadata");
assert.ok(projectTwinContext.includes("Project Twin update unavailable") && projectTwinContext.includes("no Project Twin was fabricated"), "adapter should not fabricate Project Twin state");
assert.ok(projectTwinContext.includes("CAPTURED") && projectTwinContext.includes("NOT_CAPTURED") && projectTwinContext.includes("FAILED") && projectTwinContext.includes("UNSUPPORTED") && projectTwinContext.includes("not loaded"), "screenshot states should be bounded to approved values");
assert.ok(dashboardContent.includes("ProjectTwinWorkspacePanel") && dashboardContent.includes("Build Tree — {context.buildTreeState}"), "Project Twin workspace should render build tree truth state");

assert.ok(buildTreeExplorer.includes("BuildTreeExplorerNode") && buildTreeExplorer.includes("BuildTreeExplorerModel"), "Build Tree Explorer typed model should exist");
for (const status of ["NOT_STARTED", "PLANNING_DRAFT", "STAGED", "BLOCKED", "NEEDS_DECISION", "NEEDS_PROOF", "IN_PROGRESS_LOCAL", "COMPLETED_LOCAL_ONLY", "DEFERRED"]) {
  assert.ok(buildTreeExplorer.includes(status), `Build Tree Explorer allowed status should exist: ${status}`);
}
for (const forbiddenStatus of ["MANUFACTURING_READY", "RENDERED"]) {
  assert.ok(!buildTreeExplorer.includes(`'${forbiddenStatus}'`), `Build Tree Explorer should not define forbidden completion status: ${forbiddenStatus}`);
}
assert.ok(buildTreeExplorer.includes("Build Tree not returned by runtime. Showing Project Twin planning sections only."), "empty Build Tree state should be truthful");
for (const section of ["Requirements", "Constraints", "Architecture", "Dependencies", "Tasks", "Validation", "Testing", "Packaging", "Deployment"]) {
  assert.ok(buildTreeExplorer.includes(section), `Build Tree section should exist: ${section}`);
}
assert.ok(buildTreeExplorer.includes("buildTreeDraftUpdates") && buildTreeExplorer.includes("PLANNING_DRAFT") && buildTreeExplorer.includes("STAGED"), "Back Burner Build Tree draft updates should map only to planning/staged states");
assert.ok(buildTreeExplorer.includes("Deployment remains deferred; no deploy completion is claimed."), "Deployment section should stay deferred without proof");
assert.ok(dashboardContent.includes("BuildTreeExplorerPanel") && dashboardContent.includes("Build Tree Explorer"), "Project Twin workspace should render Build Tree Explorer");
assert.ok(dashboardContent.includes("does not claim implementation complete, tests passed, build complete, deploy complete"), "Build Tree Explorer should display no-completion-copy");
for (const actionId of ["openBuildTreeExplorer", "selectBuildTreeNode", "expandBuildTreeBranch", "exportBuildTreeSummary", "convertDecisionGateToBuildTreeTask"]) {
  assert.ok(actionManifest.includes(actionId), `Build Tree action should be manifest-backed: ${actionId}`);
}
assert.ok(actionManifest.includes("Build Tree-specific export proof is not exposed") && actionManifest.includes("Decision-gate conversion requires backend task mutation proof"), "unavailable Build Tree actions should include visible disabled reasons");
assert.ok(css.includes(".solomon-build-tree-explorer") && css.includes(".solomon-build-tree-row"), "Build Tree Explorer CSS should render tree layout and rows");

assert.ok(dashboardContent.includes("Activity Timeline") && dashboardContent.includes("Deferred/empty"), "Activity Timeline should render loaded or truthful empty/deferred state");
assert.ok(actionManifest.includes("project-twin-restore") && actionManifest.includes("Restore proof is not exposed by this runtime surface."), "restore action should resolve through manifest disabled reason");
assert.ok(actionManifest.includes("project-twin-export") && actionManifest.includes("LOCAL_SUMMARY_ONLY Project Twin summary"), "export action should resolve through manifest-backed local summary boundary");
assert.ok(dashboardContent.includes("Evidence attached to active Project Twin") && dashboardContent.includes("This is not a verified global evidence engine"), "Evidence / Observations should prefer active Twin context while retaining bounded copy");

assert.ok(backBurner.includes("BackBurnerTask") && backBurner.includes("BackBurnerReviewPacket") && backBurner.includes("BackBurnerIdlePolicy"), "Back Burner model types should exist");
for (const state of ["QUEUED", "RUNNING", "STAGED", "COMPLETED_LOCAL_ONLY", "BLOCKED_DECISION_REQUIRED", "BLOCKED_AUTHORITY_REQUIRED", "BLOCKED_PROOF_REQUIRED", "BLOCKED_EXTERNAL_SIDE_EFFECT", "BLOCKED_UNSAFE", "FAILED", "CANCELLED"]) {
  assert.ok(backBurner.includes(state), `Back Burner task state should exist: ${state}`);
}
for (const category of ["REQUIREMENT_EXTRACTION", "CONSTRAINT_DISCOVERY", "UNKNOWN_DISCOVERY", "BUILD_TREE_PLANNING_UPDATE", "EVIDENCE_ORGANIZATION", "SCREENSHOT_METADATA_REVIEW", "LOCAL_SUMMARY_DRAFT", "REVIEW_PACKET_DRAFT", "EXPORT_SUMMARY_DRAFT", "LOCAL_VALIDATION_READ_ONLY", "CODE_PATCH_DRAFT_ONLY", "ACTIVITY_TIMELINE_RECORD"]) {
  assert.ok(backBurner.includes(category), `Back Burner safe planning category should exist: ${category}`);
}
for (const blocked of ["DEPLOYMENT", "PUBLISHING", "PAYMENT", "EXTERNAL_MESSAGE", "DELETE_OR_MUTATE_USER_DATA", "PACKAGE_INSTALL", "INTERNET_FETCH_WITHOUT_APPROVAL", "CONNECTOR_AUTH_MUTATION", "TITAN_RENDER_MEDIA", "FABRICATION_EXECUTION", "CAD_DFM_TOOLPATH", "MANUFACTURING_READINESS", "PUBLIC_RELEASE_ACTION", "AUTONOMOUS_EXECUTION"]) {
  assert.ok(backBurner.includes(blocked), `Back Burner blocked category should exist: ${blocked}`);
}
for (const gate of ["USER_DECISION_REQUIRED", "AUTHORITY_REQUIRED", "PROOF_REQUIRED", "EXTERNAL_SIDE_EFFECT_REQUIRED", "INTERNET_APPROVAL_REQUIRED", "PACKAGE_INSTALL_REQUIRED", "DEPLOYMENT_APPROVAL_REQUIRED", "DESTRUCTIVE_ACTION_REQUIRED", "AMBIGUOUS_INTENT", "RISKY_WORKFLOW_CONFIRMATION_REQUIRED"]) {
  assert.ok(backBurner.includes(gate), `Back Burner decision gate should exist: ${gate}`);
}
assert.ok(backBurner.includes("return { allowed: false, state: 'BLOCKED_UNSAFE'") && backBurner.includes("RISKY_WORKFLOW_CONFIRMATION_REQUIRED"), "unknown Back Burner categories should fail closed");
assert.ok(backBurner.includes("Back Burner requires an active Project Twin. No idle work was started."), "Back Burner should not run without an active Project Twin");
assert.ok(backBurner.includes("Confirm whether to create or load a Project Twin"), "no-Twin Back Burner review item should ask operator to create or load a Twin");
assert.ok(backBurner.includes("COMPLETED_LOCAL_ONLY") && backBurner.includes("STAGED") && !backBurner.includes("deployed to staging"), "safe idle outputs should stage or complete local-only without deploy claims");
assert.ok(backBurner.includes("BACK_BURNER_IDLE_ARMED") && backBurner.includes("BACK_BURNER_REVIEW_PRESENTED"), "Back Burner activity events should be represented");
assert.ok(backBurner.includes("Back Burner activity timeline persistence is not exposed by this runtime surface."), "Back Burner should disclose local/session-only activity persistence until runtime persistence confirms");
assert.ok(digitalTwinEngine.includes("ProjectTwinBackBurnerState") && digitalTwinEngine.includes("ProjectTwinReviewPacketRecord") && digitalTwinEngine.includes("ProjectTwinDecisionGateRecord"), "Project Twin persistence model should include Back Burner tasks, review packets, and decision gates");
assert.ok(digitalTwinEngine.includes("noExternalSideEffect: true") && digitalTwinEngine.includes("LOCAL_SUMMARY_ONLY") && digitalTwinEngine.includes("PLANNING_DRAFT"), "Back Burner persistence should be local-only, summary-only, and planning-draft bounded");
assert.ok(projectTwinRoutes.includes("/:twinId/back-burner/process") && projectTwinRoutes.includes("/:twinId/back-burner/tasks/:taskId") && projectTwinRoutes.includes("/:twinId/export-summary"), "Project Twin routes should expose Back Burner processing, local task review mutation, and local summary export");
assert.ok(api.includes("listProjectTwinBackBurner") && api.includes("processProjectTwinBackBurner") && api.includes("updateProjectTwinBackBurnerTask") && api.includes("exportProjectTwinSummary") && api.includes("getProjectTwinActivityTimeline"), "app API should expose Project Twin Back Burner persistence methods");
assert.ok(projectTwinContext.includes("Project Twin loaded from stored snapshot. Research/governance were not re-run.") && projectTwinContext.includes("persistedBackBurnerStatus"), "restored Project Twin context should include persisted Back Burner state without rerunning research/governance");
assert.ok(dashboardContent.includes("Back Burner / Review Queue") && backBurner.includes("While you were away, Solomon prepared safe Project Twin work for review."), "Back Burner review queue should render user-return packet copy");
assert.ok(dashboardContent.includes("Automatic idle processing is staged behind review controls in this build."), "Back Burner should avoid hidden infinite background execution by default");
assert.ok(dashboardContent.includes("setTimeout") && dashboardContent.includes("visibilitychange") && dashboardContent.includes("window.addEventListener('blur'"), "Back Burner idle controller should use bounded timer and user-away signals");
for (const actionId of ["processSafeIdleTasks", "openBackBurnerReviewQueue", "approveStagedBackBurnerTask", "editStagedBackBurnerTask", "rejectStagedBackBurnerTask", "continueBlockedBackBurnerTask", "deferBackBurnerTask", "exportBackBurnerReviewPacket"]) {
  assert.ok(actionManifest.includes(actionId), `Back Burner action should be manifest-backed: ${actionId}`);
}
assert.ok(actionManifest.includes("project-twin-back-burner-runtime") && actionManifest.includes("Marks a persisted task approved for the next governed planning step only"), "Back Burner review actions should be manifest-backed and limited to local governed planning");
assert.ok(actionManifest.includes("does not bypass governance") && actionManifest.includes("no file is published"), "Back Burner continue/export actions should preserve no-bypass/no-public-artifact boundaries");
assert.ok(!dashboardContent.includes("autonomous execution claim"), "Back Burner UI should not claim autonomous execution");
for (const reservedTwin of ["MERCHANT", "ORGANIZATION", "COMMUNICATION", "MEETING", "DECISION", "TASK", "CREDENTIAL", "FINANCIAL", "FABRICATION", "DEPLOYMENT"]) {
  assert.ok(digitalTwinEngine.includes(`'${reservedTwin}'`) && digitalTwinEngine.includes("DEFERRED_TWIN_TYPE"), `reserved/future Twin route remains deferred marker for ${reservedTwin}`);
}
for (const enabledAction of actionManifest.matchAll(/status: 'enabled'[\s\S]*?handler:/g)) {
  assert.ok(enabledAction[0].includes("handler:"), "all enabled actions should declare a handler");
}
for (const disabledAction of actionManifest.matchAll(/status: '(disabled|deferred)'[\s\S]*?truthBoundary:/g)) {
  assert.ok(disabledAction[0].includes("disabledReason:"), "all disabled/deferred actions should include a visible disabled reason");
}
assert.ok(actionManifest.includes("Evidence import/upload/index/search/summarize/verify requires backend proof"), "Evidence claims should stay bounded");
assert.ok(northStarFixtures.includes("fixture-only") && dashboardContent.includes("isNorthStarFixtureMode() ? 'fixture' : 'runtime'"), "fixture mode should require explicit dev query flag and default to runtime mode");
for (const forbiddenValue of ["18,432 evidence items", "100% system health", "all connectors connected", "92% manufacturing readiness", "render jobs completed", "deployed to staging", "2,847 tests passed", "build/test/deploy success", "production automation"]) {
  assert.ok(northStarFixtures.includes(forbiddenValue), `fixture guard list should name forbidden runtime value: ${forbiddenValue}`);
  assert.ok(!dashboardContent.includes(forbiddenValue) && !dashboardFoundation.includes(forbiddenValue), `forbidden fixture value should not render in runtime UI: ${forbiddenValue}`);
}
assert.ok(dashboardContent.includes("No active Project Twin selected. Showing loaded observations only."), "Evidence runtime copy should disclose no active Twin state");
assert.ok(dashboardContent.includes("not a verified global evidence engine"), "Evidence runtime copy should avoid global verification claims");
assert.ok(dashboardContent.includes("ProjectTwinAnchor") && dashboardContent.includes("Project Twin runtime not loaded in this dashboard context."), "Project Twin anchor/status block should render truthful empty state");
for (const workspaceId of ["home", "decision", "codegen", "fabrication", "titan", "history", "evidence", "settings"]) {
  assert.ok(workspaceManifest.includes(`id: '${workspaceId}'`), `Aug 2 workspace should be declared: ${workspaceId}`);
}
assert.ok(dashboardFoundation.includes("solomon-build-strip") && dashboardFoundation.includes("Status {declaration.status}") && dashboardFoundation.includes("Mode {activeDashboard}"), "build footer/mode/status should render across workspaces");
assert.ok(css.includes(".solomon-north-star-shell") && css.includes(".solomon-workspace-declaration"), "North Star visual shell classes should exist");


assert.ok(app.includes("SolomonDashboardFoundation"), "App should use SolomonDashboardFoundation as the outer shell");
assert.ok(!app.includes("<AdvancedWorkspace"), "App should not mount the retired parallel Advanced Workspace surface");
assert.ok(!app.includes("from './components/SolomonOSShell'") && !app.includes('from "./components/SolomonOSShell"'), "App should not reintroduce the legacy SolomonOSShell as the outer shell after dashboard foundation migration");
for (const surface of [
  "DecisionConsoleOrbAnswer",
  "CodegenConsole",
  "FabricationConsole",
  "SessionHistoryWorkspace",
  "ProviderSettings",
  "MerchantDashboard",
  "NodeCapabilityConsole",
]) {
  assert.ok(app.includes(surface), `App should preserve functional runtime surface: ${surface}`);
}

assert.ok(css.includes(".solomon-os-shell"), "styles should retain legacy Solomon OS shell class");
assert.ok(css.includes(".solomon-app-frame"), "styles should include dashboard foundation app frame class");

assert.ok(voiceTranscriptProofRuntimeTest.includes("VOICE_TRANSCRIPT_PROOF_RUNTIME_TEST_PASS"), "focused voice transcript proof runtime test should report pass marker");
assert.ok(voiceTranscriptProofRuntimeTest.includes("/api/voice-runtime/proofs"), "focused voice transcript proof runtime test should post/list the proof API route");
assert.ok(voiceTranscriptProofRuntimeTest.includes("listVoiceTranscriptProofs"), "focused voice transcript proof runtime test should read proofs back through a list helper");
assert.ok(voiceTranscriptProofRuntimeTest.includes("createDigitalTwinProjectRecord") && voiceTranscriptProofRuntimeTest.includes("readDigitalTwinProjectRecord"), "focused voice transcript proof runtime test should use a real persisted Project Twin");
assert.ok(voiceTranscriptProofRuntimeTest.includes("VOICE_TRANSCRIPT_GOVERNED_SUBMIT"), "focused voice transcript proof runtime test should verify Project Twin activity attachment");
for (const proofBoundary of ["rawAudioStored", "providerTokenRequired", "noAutoExecution", "noHiddenInternetCall", "directLlmBrowsingAllowed"]) {
  assert.ok(voiceTranscriptProofRuntimeTest.includes(proofBoundary), `focused voice transcript proof runtime test should assert ${proofBoundary}`);
}

assert.ok(voiceTranscriptProofRuntimeTest.includes("negativeProofPacket") && voiceTranscriptProofRuntimeTest.includes("NO_PROJECT_TWIN_RETURNED"), "focused voice transcript proof runtime test should cover no-Project-Twin negative path");
assert.ok(voiceTranscriptProofRuntimeTest.includes("fabricatedProjectTwin") && voiceTranscriptProofRuntimeTest.includes("must not fabricate a Project Twin"), "focused voice transcript proof runtime test should prove no Twin is fabricated");
assert.ok(voiceTranscriptProofRuntimeTest.includes("must not mutate Project Twin activity timeline"), "focused voice transcript proof runtime test should prove no Project Twin activity mutation without projectTwinId");

assert.ok(voiceTranscriptProofRuntimeTest.includes("VOICE_TRANSCRIPT_HASH_REQUIRED") && voiceTranscriptProofRuntimeTest.includes("missing transcriptHash rejection must not persist a proof"), "focused voice transcript proof runtime test should fail closed on missing transcriptHash");
assert.ok(voiceTranscriptProofRuntimeTest.includes("GOVERNED_ROUTE_INVALID") && voiceTranscriptProofRuntimeTest.includes("malformed governedRoute rejection must not persist a proof"), "focused voice transcript proof runtime test should fail closed on malformed route metadata");
assert.ok(voiceTranscriptProofRuntimeTest.includes("PROJECT_TWIN_NOT_FOUND") && voiceTranscriptProofRuntimeTest.includes("invalid projectTwinId must not fabricate a Project Twin"), "focused voice transcript proof runtime test should fail closed on invalid projectTwinId");
assert.ok(voiceTranscriptProofRuntimeTest.includes("malformed proof packets must not mutate Project Twin activity timeline"), "focused voice transcript proof runtime test should prove malformed packets do not attach Project Twin activity");
assert.ok(voiceTranscriptProofRuntimeTest.includes("getVoiceTranscriptProofDiagnostics") && voiceTranscriptProofRuntimeTest.includes("malformed packets should increment aggregate rejection diagnostics"), "focused voice transcript proof runtime test should cover rejection diagnostics endpoint");
assert.ok(voiceTranscriptProofRuntimeTest.includes("voice proof rejection diagnostics must not include raw audio or raw transcript text") && voiceTranscriptProofRuntimeTest.includes("voice proof rejection diagnostics must not include malformed route payload"), "focused voice transcript proof runtime test should prove diagnostics exclude raw payloads");
assert.ok(api.includes("getVoiceTranscriptProofDiagnostics") && voiceRuntimeRoute.includes("RUNTIME_AGGREGATE_ONLY"), "API client and route should expose aggregate-only voice proof diagnostics");
assert.ok(voiceTranscriptProofRuntimeTest.includes("live diagnostics UI model should surface non-zero rejection counts") && voiceTranscriptProofRuntimeTest.includes("unavailableDiagnosticsSummary"), "focused voice transcript proof runtime test should prove live and unavailable diagnostics UI states");
assert.ok(voiceTranscriptProofRuntimeTest.includes("live diagnostics UI model must not surface raw audio or raw transcript text") && voiceTranscriptProofRuntimeTest.includes("live diagnostics UI model must not surface provider token values"), "focused voice transcript proof runtime test should prove live diagnostics UI excludes raw/provider payloads");
assert.ok(voiceTranscriptProofRuntimeTest.includes("visual diagnostics label should include accepted proof count") && voiceTranscriptProofRuntimeTest.includes("visual diagnostics label should include aggregate-only storage status"), "focused voice transcript proof runtime test should prove visual diagnostics labels");
assert.ok(voiceTranscriptProofRuntimeTest.includes("visual diagnostics label must not render") && voiceTranscriptProofRuntimeTest.includes("REQUEST_BODY_ECHO_MUST_NOT_RENDER"), "focused voice transcript proof runtime test should prove visual diagnostics labels exclude payload echoes");
assert.ok(voiceTranscriptProofRuntimeTest.includes("failed diagnostics fetch should render unavailable fallback state") && voiceTranscriptProofRuntimeTest.includes("failed diagnostics fetch must not fabricate"), "focused voice transcript proof runtime test should prove failed diagnostics fetch fallback does not fabricate counts");
assert.ok(voiceTranscriptProofRuntimeTest.includes("failed diagnostics fetch label must not render") && voiceTranscriptProofRuntimeTest.includes("REQUEST_BODY_ECHO_MUST_NOT_RENDER"), "focused voice transcript proof runtime test should prove failed diagnostics fetch excludes payload echoes");
assert.ok(voiceTranscriptProofRuntimeTest.includes("loaded diagnostics source should be API") && voiceTranscriptProofRuntimeTest.includes("failed diagnostics fetch source should be EMPTY_STATE"), "focused voice transcript proof runtime test should prove diagnostics source state");
assert.ok(voiceTranscriptProofRuntimeTest.includes("EMPTY_STATE diagnostics row model should render EMPTY_STATE badge text") && voiceTranscriptProofRuntimeTest.includes("API diagnostics row model should render API badge text"), "focused voice transcript proof runtime test should prove diagnostics row badges");
assert.ok(voiceTranscriptProofRuntimeTest.includes("EMPTY_STATE diagnostics row model must not fabricate") && voiceTranscriptProofRuntimeTest.includes("EMPTY_STATE diagnostics row model must not render"), "focused voice transcript proof runtime test should prove EMPTY_STATE diagnostics row stays unfabricated and payload-free");
assert.ok(dashboardContent.includes("manual-capture-smoke") && voiceRuntimeAdapters.includes("Manual capture smoke proof does not claim production always-listening readiness."), "Voice Runtime / Privacy panel should render manual capture smoke row and no always-listening claim");
assert.ok(dashboardContent.includes("manual-capture-permission-denied") && dashboardContent.includes("permissionDeniedSmokeSummary") && voiceRuntimeAdapters.includes("MICROPHONE_PERMISSION_DENIED"), "Voice Runtime / Privacy panel should distinguish permission denied from browser unavailable");
assert.ok(dashboardContent.includes("Raw audio is discarded by default. The transcript proof packet routes through governance before any action.") && voiceRuntimeAdapters.includes("governedSubmitRoute="), "Voice Runtime / Privacy panel should show raw-audio discard and governed submit route copy");
assert.ok(voiceRuntimeAdapters.includes("ManualCaptureSmokeState") && voiceRuntimeAdapters.includes("createManualCaptureSmokeTranscriptProof"), "manual capture smoke model and proof helper should exist");
assert.ok(dashboardContent.includes('local-stt-adapter') && dashboardContent.includes('Local STT availability is proof-bounded. Cloud STT remains config-held and is not a default path.'), 'Voice Runtime / Privacy panel should render Local STT Adapter row and config-held copy');
assert.ok(dashboardContent.includes('STT output must create a transcript proof packet and route through governance before any action.') && voiceRuntimeAdapters.includes('LocalSttAdapterAvailability'), 'Local STT Adapter row should require transcript proof and governance route');
assert.ok(voiceRuntimeAdapters.includes('LOCAL_STT_UNAVAILABLE') && voiceRuntimeAdapters.includes('LOCAL_STT_CONFIG_HOLD') && voiceRuntimeAdapters.includes('TEST_TRANSCRIPT_ONLY'), 'local STT adapter model should expose unavailable, config-held, and test transcript states');
assert.ok(voiceRuntimeAdapters.includes('cloudSttDefault: false') && voiceRuntimeAdapters.includes('providerTokenRequired: false') && voiceRuntimeAdapters.includes('rawAudioStored: false'), 'local STT adapter proof should preserve no cloud default, no token, and no raw audio boundaries');
assert.ok(packageJson.includes('solomon:local-stt-adapter-proof') && packageJson.includes('scripts/solomon-local-stt-adapter-proof.mjs'), 'local STT adapter proof script should be registered');
assert.ok(voiceTranscriptProofRuntimeTest.includes("manual capture smoke proof should generate transcriptHash") && voiceTranscriptProofRuntimeTest.includes("manual capture smoke proof must not claim production always-listening readiness"), "focused runtime test should cover manual capture smoke transcript proof and no production readiness claim");
assert.ok(voiceTranscriptProofRuntimeTest.includes("permission denied must not be treated as browser unavailable") && voiceTranscriptProofRuntimeTest.includes("permission denied must not generate transcript proof from denied capture"), "focused runtime test should prove permission denied fails closed distinctly from browser unavailable");
assert.ok(packageJson.includes("solomon:manual-capture-smoke-proof") && voiceRuntimeProof.includes("manual capture smoke proof coverage"), "manual capture smoke proof script should be registered and required by voice runtime proof");

console.log("solomon os shell and dashboard foundation launch validation passed");

// README-scope flagship completion validation markers.
{
  const readmeScopeDashboard = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
  const packageJsonReadmeScope = readFileSync("package.json", "utf8");
  const serverIndexReadmeScope = readFileSync("server/src/index.ts", "utf8");
  for (const marker of ["README-Scope Flagship Completion Command Center","Solomon is not a chatbot. Conversation is the interface; governance is the product.","All README-scope lanes are visible. Incomplete lanes are labeled, not hidden.","Planning is never represented as execution.","Generated code is never represented as deployed software.","Fabrication planning is not CAD, rendering, or manufacturing readiness.","Titan and Kingmaker remain governed runtime status surfaces unless independent proof exists.","Every workflow exposes current capability, missing capability, blockers, proof state, and next action.","Public SaaS readiness, autonomous execution, connector writes, manufacturing readiness, and signed installer readiness require proof before claim."]) assert.ok(readmeScopeDashboard.includes(marker), `README-scope copy missing ${marker}`);
  for (const selector of ["readme-scope-flagship-completion","readme-scope-lane-table","repository-integrity-board","solomon-runtime-board","governance-engine-board","decision-engine-board","truth-envelope-board","audit-logging-board","offline-first-board","provider-abstraction-board","digital-twin-engine-board","project-twin-production-board","project-twin-restore-board","build-tree-runtime-board","evidence-attachment-workspace","screenshot-metadata-workspace","research-governance-attachment-board","activity-timeline-board","export-summary-board","voice-recognition-status-board","text-to-speech-status-board","codegen-proof-diff-path","fabrication-manufacturing-planning-board","crm-context-memory-board","merchant-demonstration-board","clover-dry-run-diff-board","source-backed-answers-board","actual-operator-controls","titan-runtime-status-board","kingmaker-runtime-status-board","package-signing-installer-board","public-website-cloudflare-board","release-gates-board"]) assert.ok(readmeScopeDashboard.includes(selector), `README-scope selector missing ${selector}`);
  assert.ok(packageJsonReadmeScope.includes("solomon:readme-scope-flagship-completion-proof") && packageJsonReadmeScope.includes("test:readme-scope-flagship-completion"), "README-scope scripts should be registered");
  assert.ok(serverIndexReadmeScope.includes("/api/readme-scope-flagship") && serverIndexReadmeScope.includes("readmeScopeFlagshipRouter"), "README-scope route should be registered");
  for (const path of ["docs/AUG2_README_SCOPE_FLAGSHIP_COMPLETION_PLAN.md","scripts/solomon-readme-scope-flagship-completion-proof.mjs","tests/readme-scope-flagship-completion/run.ts"]) assert.ok(readFileSync(path, "utf8").length > 0, `README-scope artifact missing ${path}`);
}


// Functional closure validation markers.
{
  const dashboard = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
  const pkg = readFileSync("package.json", "utf8");
  const serverIndex = readFileSync("server/src/index.ts", "utf8");
  for (const marker of ["Flagship Demo Walkthrough","flagship-demo-walkthrough","flagship-proof-ledger-board","aug2-release-gate-summary","next-fastest-closure-action"]) assert.ok(dashboard.includes(marker), `functional closure dashboard marker missing ${marker}`);
  assert.ok(serverIndex.includes("/api/flagship-proof-ledger") && serverIndex.includes("flagshipProofLedgerRouter"), "proof ledger route mount missing");
  for (const marker of ["solomon:flagship-functional-closure-proof","solomon:aug2-flagship-gate-runner","test:project-twin-flagship-functional","test:evidence-source-flagship-functional"]) assert.ok(pkg.includes(marker), `functional closure package script missing ${marker}`);
  for (const path of ["docs/AUG2_FLAGSHIP_FUNCTIONAL_CLOSURE_PLAN.md","app/src/dashboard/flagshipProofLedger.ts","app/src/dashboard/flagshipDemoWalkthrough.ts"]) assert.ok(readFileSync(path, "utf8").includes("No fake readiness") || readFileSync(path, "utf8").length > 0, `functional closure doc/model missing ${path}`);
  for (const unsafe of ["publicSaasReady: true","autonomousExecutionReady: true","signedInstallerReady: true","manufacturingReady: true"]) assert.ok(!dashboard.includes(unsafe), `unsafe marker present ${unsafe}`);
}

// Holographic UI mock pass validation markers.
{
  const dashboard = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
  const pkg = readFileSync("package.json", "utf8");
  const appSource = readFileSync("app/src/App.tsx", "utf8");
  const cssSource = readFileSync("app/src/styles.css", "utf8");
  const holoConfigSource = readFileSync("app/src/dashboard/solomonHolographicUiConfig.ts", "utf8");
  for (const path of [
    // (retired in single-shell convergence: dashboard SolomonOSShell + VoiceCommandDock)
    "app/src/dashboard/components/HolographicWorkspace.tsx",
    "app/src/dashboard/components/HolographicOrb.tsx",
    "app/src/dashboard/components/EvidenceGraphCanvas.tsx",
    "app/src/dashboard/components/TwinContextRail.tsx",
    "app/src/dashboard/components/ModuleModeOverlay.tsx",
    "app/src/dashboard/components/ReadinessTruthBadge.tsx",
    "app/src/dashboard/components/OperatorEditPanel.tsx",
    "app/src/dashboard/components/SolomonLogoMark.tsx",
    "app/src/dashboard/components/GameCreationWorkflowPreview.tsx",
    "app/src/dashboard/solomonHolographicUiConfig.ts",
    "app/src/dashboard/holographicMockData.ts",
    "app/src/dashboard/evidenceGraphAdapters.ts",
    "app/src/dashboard/spatialTwinZones.ts",
    "app/src/dashboard/components/SpatialTwinWorkspace.tsx",
    "app/src/dashboard/components/SelectableWorkspaceZone.tsx",
    "app/src/dashboard/components/WorkspaceZoneInspector.tsx",
    "app/src/dashboard/components/FileFunctionExplainer.tsx",
    "app/src/dashboard/components/DependencyLine.tsx",
    "app/src/dashboard/components/VoiceSelectionRouter.tsx",
    "docs/SOLOMON_HOLOGRAPHIC_UI_IMPLEMENTATION.md",
    "docs/SOLOMON_CLAUDE_UI_MOCK_HANDOFF.md",
    "scripts/solomon-holographic-ui-implementation-proof.mjs",
    "tests/holographic-ui-implementation/run.ts",
  ]) assert.ok(existsSync(path), `holographic UI mock artifact missing ${path}`);

  for (const selector of [
    "solomon-os-shell",
    "decision-console-holographic-workspace",
    "evidence-dashboard-holographic-workspace",
    "codegen-holographic-workspace",
    "fabrication-holographic-workspace",
    "titan-holographic-workspace",
    "history-holographic-workspace",
    "settings-holographic-workspace",
    "crm-holographic-workspace",
    "merchant-holographic-workspace",
    "operations-holographic-workspace",
    "holographic-workspace",
    "holographic-orb",
    "evidence-graph-canvas",
    "voice-command-dock",
    "twin-context-rail",
    "readiness-truth-badge",
    "operator-edit-panel",
    "solomon-logo-mark",
    "unknown-node",
    "proof-gate-node",
    "relationship-edge",
    "twin-node",
    "source-card-node",
    "game-creation-voice-workflow-preview",
    "digital-twin-render-stack",
    "build-tree-runtime-board",
    "spatial-twin-workspace",
    "selectable-workspace-zone",
    "codegen-subsystem-quadrant",
    "workspace-zone-inspector",
    "file-function-explainer",
    "dependency-line",
    "voice-selection-router",
  ]) assert.ok(dashboard.includes(selector) || appSource.includes(selector) || holoConfigSource.includes(selector), `holographic UI selector missing ${selector}`);

  assert.ok(dashboard.includes("HOLOGRAPHIC_MODULE_CONFIG.decision"), "Decision Console must mount the holographic workspace");
  assert.ok(dashboard.includes("HOLOGRAPHIC_MODULE_CONFIG.evidence"), "Evidence Dashboard must mount the shared holographic graph substrate");
  assert.ok(dashboard.includes("HOLOGRAPHIC_MODULE_CONFIG.crm") && dashboard.includes("HOLOGRAPHIC_MODULE_CONFIG.merchant") && dashboard.includes("HOLOGRAPHIC_MODULE_CONFIG.operations"), "CRM/Merchant/Operations preview workspaces must be mounted even if preview-only");
  assert.ok(dashboard.includes("GameCreationWorkflowPreview"), "game creation workflow preview must be mounted");
  assert.ok(!appSource.includes("SolomonOSShell"), "App.tsx must NOT mount SolomonOSShell (retired in single-shell convergence)");
  assert.ok(appSource.includes("SolomonDashboardFoundation"), "App.tsx mounts the one shell (SolomonDashboardFoundation)");

  const graphCanvasSource = readFileSync("app/src/dashboard/components/EvidenceGraphCanvas.tsx", "utf8");
  for (const componentName of ["EvidenceNode", "UnknownNode", "ProofGateNode", "RelationshipEdge", "TwinNode", "SourceCardNode"]) {
    assert.ok(graphCanvasSource.includes(`export function ${componentName}`), `EvidenceGraphCanvas.tsx must export ${componentName}`);
  }

  const adaptersSource = readFileSync("app/src/dashboard/evidenceGraphAdapters.ts", "utf8");
  for (const adapterFn of ["decisionConsoleGraphAdapter", "crmGraphAdapter", "merchantGraphAdapter", "operationsGraphAdapter"]) {
    assert.ok(adaptersSource.includes(`export function ${adapterFn}`) && dashboard.includes(`${adapterFn}()`), `evidenceGraphAdapters.ts adapter ${adapterFn} must be exported and called from SolomonDashboardContent`);
  }

  // Spatial Twin Workspace: CodeGen/Titan/Fabrication render a
  // voice-selectable zone workbench, not just a static graph.
  const spatialZonesSource = readFileSync("app/src/dashboard/spatialTwinZones.ts", "utf8");
  const spatialWorkspaceSource = readFileSync("app/src/dashboard/components/SpatialTwinWorkspace.tsx", "utf8");
  const zoneComponentSource = readFileSync("app/src/dashboard/components/SelectableWorkspaceZone.tsx", "utf8");
  const inspectorSource = readFileSync("app/src/dashboard/components/WorkspaceZoneInspector.tsx", "utf8");
  const routerSource = readFileSync("app/src/dashboard/components/VoiceSelectionRouter.tsx", "utf8");
  for (const [file, name] of [[spatialWorkspaceSource, "SpatialTwinWorkspace"], [zoneComponentSource, "SelectableWorkspaceZone"], [inspectorSource, "WorkspaceZoneInspector"]]) {
    assert.ok(file.includes(`export function ${name}`), `${name} must be exported`);
  }
  const codegenEditorWorkspaceSource = readFileSync("app/src/dashboard/components/CodeGenEditorWorkspace.tsx", "utf8");
  const titanEditorWorkspaceSource = readFileSync("app/src/dashboard/components/TitanEditorWorkspace.tsx", "utf8");
  const fabricationEditorWorkspaceSource = readFileSync("app/src/dashboard/components/FabricationEditorWorkspace.tsx", "utf8");
  const evidenceEditorWorkspaceSource = readFileSync("app/src/dashboard/components/EvidenceEditorWorkspace.tsx", "utf8");
  assert.ok(codegenEditorWorkspaceSource.includes("<SpatialTwinWorkspace") && codegenEditorWorkspaceSource.includes('moduleId="codegen"') && codegenEditorWorkspaceSource.includes("zones={CODEGEN_ZONES}"), "CodeGenEditorWorkspace must mount SpatialTwinWorkspace with CODEGEN_ZONES");
  assert.ok(titanEditorWorkspaceSource.includes("<SpatialTwinWorkspace") && titanEditorWorkspaceSource.includes('moduleId="titan"') && titanEditorWorkspaceSource.includes("zones={TITAN_ZONES}"), "TitanEditorWorkspace must mount SpatialTwinWorkspace with TITAN_ZONES");
  assert.ok(fabricationEditorWorkspaceSource.includes("<SpatialTwinWorkspace") && fabricationEditorWorkspaceSource.includes('moduleId="fabrication"') && fabricationEditorWorkspaceSource.includes("zones={FABRICATION_ZONES}"), "FabricationEditorWorkspace must mount SpatialTwinWorkspace with FABRICATION_ZONES");
  assert.ok(dashboard.includes("legacy graph engine"), "legacy EvidenceGraphCanvas graph must remain reachable (collapsed) inside the editor-shell pages, not deleted");

  // Editor-shell (UE5-style construction editor) validation markers.
  const editorShellSource = readFileSync("app/src/dashboard/components/SolomonEditorShell.tsx", "utf8");
  const editorViewportSource = readFileSync("app/src/dashboard/components/EditorViewport.tsx", "utf8");
  const editorOutlinerSource = readFileSync("app/src/dashboard/components/EditorOutliner.tsx", "utf8");
  const editorInspectorSource = readFileSync("app/src/dashboard/components/EditorInspector.tsx", "utf8");
  const editorContentBrowserSource = readFileSync("app/src/dashboard/components/EditorContentBrowser.tsx", "utf8");
  const editorTimelineSource = readFileSync("app/src/dashboard/components/EditorTimeline.tsx", "utf8");
  for (const path of [
    "app/src/dashboard/components/SolomonEditorShell.tsx",
    "app/src/dashboard/components/EditorViewport.tsx",
    "app/src/dashboard/components/EditorOutliner.tsx",
    "app/src/dashboard/components/EditorInspector.tsx",
    "app/src/dashboard/components/EditorContentBrowser.tsx",
    "app/src/dashboard/components/EditorTimeline.tsx",
    "app/src/dashboard/components/CodeGenEditorWorkspace.tsx",
    "app/src/dashboard/components/TitanEditorWorkspace.tsx",
    "app/src/dashboard/components/FabricationEditorWorkspace.tsx",
    "app/src/dashboard/components/EvidenceEditorWorkspace.tsx",
  ]) assert.ok(existsSync(path), `editor-shell artifact missing ${path}`);
  for (const [file, name] of [
    [editorShellSource, "SolomonEditorShell"],
    [editorViewportSource, "EditorViewport"],
    [editorOutlinerSource, "EditorOutliner"],
    [editorInspectorSource, "EditorInspector"],
    [editorContentBrowserSource, "EditorContentBrowser"],
    [editorTimelineSource, "EditorTimeline"],
  ] as const) {
    assert.ok(file.includes(`export function ${name}`), `${name} must be exported`);
  }
  for (const selector of [
    "solomon-editor-shell",
    "editor-viewport",
    "editor-outliner",
    "editor-inspector",
    "editor-content-browser",
    "editor-timeline",
    "codegen-editor-workspace",
    "titan-editor-workspace",
    "fabrication-editor-workspace",
    "evidence-editor-workspace",
    "decision-command-cockpit",
  ]) assert.ok(holoConfigSource.includes(selector), `editor-shell selector missing from solomonHolographicUiConfig.ts: ${selector}`);
  for (const [file, name] of [
    [codegenEditorWorkspaceSource, "CodeGenEditorWorkspace"],
    [titanEditorWorkspaceSource, "TitanEditorWorkspace"],
    [fabricationEditorWorkspaceSource, "FabricationEditorWorkspace"],
    [evidenceEditorWorkspaceSource, "EvidenceEditorWorkspace"],
  ] as const) {
    assert.ok(file.includes("<SolomonEditorShell"), `${name} must mount SolomonEditorShell`);
    assert.ok(file.includes("EditorViewport"), `${name} must use EditorViewport`);
    assert.ok(file.includes("EditorOutliner"), `${name} must use EditorOutliner`);
    assert.ok(file.includes("EditorInspector"), `${name} must use EditorInspector`);
    assert.ok(file.includes("EditorContentBrowser"), `${name} must use EditorContentBrowser`);
    assert.ok(file.includes("EditorTimeline"), `${name} must use EditorTimeline`);
    assert.ok(file.includes("VoiceSelectionRouter"), `${name} must mount a VoiceSelectionRouter voice dock`);
    assert.ok(dashboard.includes(`<${name}`), `${name} must be mounted in SolomonDashboardContent`);
  }
  assert.ok(!spatialWorkspaceSource.includes("<VoiceSelectionRouter") && !spatialWorkspaceSource.includes("from './VoiceSelectionRouter'"), "SpatialTwinWorkspace must not duplicate the editor shell's voice dock (one voice dock per workspace)");
  assert.ok(dashboard.includes("decision-command-cockpit") || dashboard.includes("HOLOGRAPHIC_INTERFACE_SELECTORS.decisionCommandCockpit"), "Decision Console must carry the decision-command-cockpit selector");
  for (const title of ["Frontend UI", "Backend / API", "Data / Models", "Tests / Runtime", "Auth / Security", "Deployment / Package", "Requirements / Evidence", "Build Tree / Proof Gates"]) {
    assert.ok(spatialZonesSource.includes(title), `missing CodeGen zone: ${title}`);
  }
  for (const title of ["World / Lore", "Characters", "Scenes / Levels", "Gameplay Systems", "Assets / Props", "Audio / Music", "Render Queue / Preview", "Build / Export / Proof Gates"]) {
    assert.ok(spatialZonesSource.includes(title), `missing Titan zone: ${title}`);
  }
  for (const title of ["CAD Model", "Components / Assembly", "Materials", "Tolerances", "BOM", "Simulation / Stress", "Toolpath / Process Plan", "Manufacturing Proof Gates"]) {
    assert.ok(spatialZonesSource.includes(title), `missing Fabrication zone: ${title}`);
  }
  for (const example of ["Open square one", "Explain backend API", "Show files for auth", "Open dependency line", "Generate frontend shell", "Run tests for this zone"]) {
    assert.ok(routerSource.includes(example), `missing voice selection example command: ${example}`);
  }
  for (const truthPhrase of ["Manufacturing Planning Readiness", "Engineering validation required", "CAD proof missing", "Toolpath proof missing", "Physical fabrication not started"]) {
    assert.ok(spatialZonesSource.includes(truthPhrase), `missing Fabrication truth-boundary copy: ${truthPhrase}`);
  }
  assert.ok(spatialZonesSource.includes("executed: false") && spatialZonesSource.includes("never execute"), "zone voice command matcher must guarantee action verbs are proposal-only, never executed");

  // Proof ledger placement: must not dominate the interface (collapsed, not
  // rendered unconditionally ahead of Mission Center).
  assert.ok(!/return <><ReadmeScopeFlagshipCompletionCommandCenter \/><HomeDashboard/.test(dashboard), "proof ledger command center must not render as unconditional top content before HomeDashboard");
  assert.ok(/defaultOpen=\{false\}[^]{0,400}ReadmeScopeFlagshipCompletionCommandCenter/.test(dashboard), "proof ledger command center must be inside a defaultOpen={false} collapsible panel");


  // Clean idle + live Digital Twin workspace validation markers.
  const cleanIdleSource = readFileSync("app/src/dashboard/components/SolomonCleanIdleState.tsx", "utf8");
  const missionActiveSource = readFileSync("app/src/dashboard/components/MissionActiveWorkspace.tsx", "utf8");
  const nodeRailSource = readFileSync("app/src/dashboard/components/ActiveNodeRail.tsx", "utf8");
  const liveTwinWorkspaceSource = readFileSync("app/src/dashboard/components/LiveDigitalTwinWorkspace.tsx", "utf8");
  const diagnosticsSource = readFileSync("app/src/dashboard/components/AdvancedDiagnosticsPanel.tsx", "utf8");
  for (const path of [
    "app/src/dashboard/components/SolomonCleanIdleState.tsx",
    "app/src/dashboard/components/MissionActiveWorkspace.tsx",
    "app/src/dashboard/components/ActiveNodeRail.tsx",
    "app/src/dashboard/components/LiveDigitalTwinWorkspace.tsx",
    "app/src/dashboard/components/CodegenLiveDigitalTwin.tsx",
    "app/src/dashboard/components/TitanLiveDigitalTwin.tsx",
    "app/src/dashboard/components/FabricationLiveDigitalTwin.tsx",
    "app/src/dashboard/components/EvidenceReportLiveDigitalTwin.tsx",
    "app/src/dashboard/components/InvestmentLiveDigitalTwin.tsx",
    "app/src/dashboard/components/AdvancedDiagnosticsPanel.tsx",
  ]) assert.ok(existsSync(path), `live-twin artifact missing ${path}`);
  for (const selector of [
    "solomon-clean-idle-state",
    "mission-active-workspace",
    "active-node-rail",
    "live-digital-twin-workspace",
    "codegen-live-digital-twin",
    "titan-live-digital-twin",
    "fabrication-live-digital-twin",
    "evidence-report-live-digital-twin",
    "investment-live-digital-twin",
    "advanced-diagnostics-panel",
  ]) assert.ok(holoConfigSource.includes(selector), `live-twin selector missing from solomonHolographicUiConfig.ts: ${selector}`);
  assert.ok(cleanIdleSource.includes("What are we building, deciding, or investigating?") && cleanIdleSource.includes("Nothing executes without your confirmation."), "clean idle state must carry central question and no-execution copy");
  assert.ok(nodeRailSource.includes("Tools are hidden until active."), "active node rail must state that tools are hidden until active");
  const intakeFlowSource = readFileSync("app/src/dashboard/components/MissionIntakeFlow.tsx", "utf8");
  assert.ok(dashboard.includes("<MissionIntakeFlow"), "Decision Console must mount the staged mission intake flow");
  assert.ok(intakeFlowSource.includes("<SolomonCleanIdleState") && intakeFlowSource.includes("<MissionActiveWorkspace"), "intake flow must span clean idle through active mission workspace");
  assert.ok(intakeFlowSource.includes("'understanding'") && intakeFlowSource.includes("'gathering'") && intakeFlowSource.includes("'evidence-ready'") && intakeFlowSource.includes("setConfirmed(true)"), "intake flow must stage orb understanding/gathering, evidence wall, then click-confirmed workspace");
  for (const selector of ["mission-intake-flow", "orb-mission-intake", "evidence-confirmation-wall", "titan-creation-idle-state", "titan-studio-workspace"]) {
    assert.ok(holoConfigSource.includes(selector), `intake selector missing from solomonHolographicUiConfig.ts: ${selector}`);
  }
  const titanStudioSource = readFileSync("app/src/dashboard/components/TitanStudioWorkspace.tsx", "utf8");
  assert.ok(dashboard.includes("<NodeProjectList") && dashboard.includes("<TitanStudioWorkspace"), "Titan must stage project list -> Solomon-routed intake -> studio");
  const titanMediaSource = readFileSync("app/src/dashboard/components/TitanMediaConstruction.tsx", "utf8");
  assert.ok(titanMediaSource.includes("<TitanLiveDigitalTwin") && titanStudioSource.includes("<TitanEditorWorkspace"), "Titan studio must compose the live twin (via pipeline) and voice-operated editor");
  assert.ok(titanStudioSource.includes("<TitanConceptInitiationPanel") && titanStudioSource.includes("<TitanKingmakerHandoffPanel"), "Titan studio must span concept initiation through Kingmaker handoff");
  assert.ok(titanMediaSource.includes("KINGMAKER_BOUNDARY_COPY"), "Titan Kingmaker handoff must stay behind the shared boundary copy");
  const codegenStudioSource = readFileSync("app/src/dashboard/components/CodeGenBuildStudio.tsx", "utf8");
  assert.ok(dashboard.includes("<NodeProjectList") && dashboard.includes("<CodeGenBuildStudioWorkspace"), "CodeGen must stage project list -> Solomon-routed intake -> studio");
  assert.ok(codegenStudioSource.includes("<VoiceWakeDock") && codegenStudioSource.includes("<BuildTreeNarrator"), "CodeGen studio must be wake-word voice-first with a build-tree narrator");
  assert.ok(codegenStudioSource.includes("Waking never executes anything."), "the wake dock must state waking never executes");
  for (const selector of ["codegen-build-idle-state", "codegen-build-studio-workspace", "voice-wake-dock", "build-tree-narrator"]) {
    assert.ok(holoConfigSource.includes(selector), `CodeGen studio selector missing: ${selector}`);
  }
  const assistantSource = readFileSync("app/src/dashboard/components/SolomonAssistantPresence.tsx", "utf8");
  assert.ok(dashboard.includes("<SolomonAssistantPresence"), "the Solomon assistant must be present across dashboards");
  assert.ok(assistantSource.includes("onNavigate(target.dashboard)") && assistantSource.includes("AdviceSourcesPanel"), "assistant must navigate by voice and back advice with sources");
  assert.ok(dashboard.includes("<NodeProjectList") && dashboard.includes("<FabricationStudioWorkspace") && dashboard.includes("<EvidenceResearchStudioWorkspace"), "Fabrication and Evidence must stage project list -> Solomon-routed intake -> studio");
  for (const selector of ["solomon-assistant-presence", "advice-evidence-sources", "fabrication-studio-workspace", "evidence-research-studio-workspace"]) {
    assert.ok(holoConfigSource.includes(selector), `assistant/flow selector missing: ${selector}`);
  }
  const runtimeBridgeSource = readFileSync("app/src/dashboard/solomonRuntimeUiBridge.ts", "utf8");
  const composerSource = readFileSync("app/src/dashboard/components/GlobalSolomonCommandComposer.tsx", "utf8");
  // Migrated + retired: the retired SolomonVoiceRuntimePanel is DELETED. The
  // decision mode must NOT own a separate voice-capture surface — there is one
  // voice+command environment (the command-bar composer).
  assert.ok(!existsSync("app/src/dashboard/components/SolomonVoiceRuntimePanel.tsx"), "the retired SolomonVoiceRuntimePanel must be deleted");
  assert.ok(!dashboard.includes("<SolomonVoiceRuntimePanel"), "decision mode must not mount a separate voice-capture surface (one voice environment in the shell command bar)");
  assert.ok(runtimeBridgeSource.includes("getConnectivityStatus") && runtimeBridgeSource.includes("buildConnectorProposal"), "runtime bridge must wire real connectivity + governed connector proposals");
  assert.ok(!runtimeBridgeSource.includes("executeConnectorOperation") && !composerSource.includes("api.runtimeExecute"), "voice UI must never execute connectors directly — proposal only");
  for (const selector of ["solomon-voice-runtime-panel", "transcript-review-gate", "connector-proposal-card", "adapter-readiness-board", "mission-audit-result"]) {
    assert.ok(holoConfigSource.includes(selector), `runtime selector missing from config: ${selector}`);
  }
  for (const selector of ["solomon-jarvis-voice-interface", "wake-command-control", "persistent-listening-state", "push-to-talk-control", "typed-fallback-control", "solomon-speaking-state", "barge-in-control", "voice-degraded-mode"]) {
    assert.ok(holoConfigSource.includes(selector), `Jarvis voice selector missing from config: ${selector}`);
  }
  assert.ok(runtimeBridgeSource.includes("planConnectorVoiceCommand") && runtimeBridgeSource.includes("runMissionRuntimeResearchQuestion"), "runtime bridge must call the recovered mission-runtime + connector-orchestration spine");
  assert.ok(missionActiveSource.includes("<ActiveNodeRail") && missionActiveSource.includes("<LiveDigitalTwinWorkspace"), "mission workspace must compose node rail and live twin surface");
  assert.ok((dashboard.match(/<AdvancedDiagnosticsPanel/g) ?? []).length >= 5, "editor shells and status walls must sit inside collapsed AdvancedDiagnosticsPanel sections");
  assert.ok(liveTwinWorkspaceSource.includes("clean_idle") && liveTwinWorkspaceSource.includes("web_app_build") && liveTwinWorkspaceSource.includes("investment_analysis"), "live twin workspace must switch by mission surface");
  assert.ok(diagnosticsSource.includes("Not loaded yet") && diagnosticsSource.includes("Needs setup") && diagnosticsSource.includes("Needs runtime proof"), "diagnostics panel must define human replacements for raw runtime labels");

  for (const phrase of ["Ready to manufacture","All systems operational","All connected apps green","Final game is complete","Render complete","Manufacturing ready"]) {
    assert.ok(!dashboard.includes(phrase) && !cssSource.includes(phrase), `forbidden unconditional claim present: ${phrase}`);
  }

  assert.ok(pkg.includes("solomon:holographic-ui-implementation-proof") && pkg.includes("scripts/solomon-holographic-ui-implementation-proof.mjs"), "holographic UI proof script should be registered");
  assert.ok(pkg.includes("test:holographic-ui-implementation") && pkg.includes("tests/holographic-ui-implementation/run.ts"), "holographic UI runtime test should be registered");
}

// Human-first Solomon Editor UX pass validation markers.
{
  const dashboard = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
  const spatialZonesSource = readFileSync("app/src/dashboard/spatialTwinZones.ts", "utf8");
  const codegenEditorWorkspaceSource = readFileSync("app/src/dashboard/components/CodeGenEditorWorkspace.tsx", "utf8");
  const titanEditorWorkspaceSource = readFileSync("app/src/dashboard/components/TitanEditorWorkspace.tsx", "utf8");
  const fabricationEditorWorkspaceSource = readFileSync("app/src/dashboard/components/FabricationEditorWorkspace.tsx", "utf8");
  const evidenceEditorWorkspaceSource = readFileSync("app/src/dashboard/components/EvidenceEditorWorkspace.tsx", "utf8");
  const editorInspectorSource = readFileSync("app/src/dashboard/components/EditorInspector.tsx", "utf8");
  const cssSource = readFileSync("app/src/styles.css", "utf8");

  assert.ok(spatialZonesSource.includes("humanTitle") && spatialZonesSource.includes("humanSummary") && spatialZonesSource.includes("humanExplainer"), "SpatialZone must define humanTitle/humanSummary/humanExplainer fields");
  for (const humanTitle of ["What users see", "What the app does", "Where data lives", "Is it working?", "Who can access it?", "How it ships", "What you asked for", "What's safe to build next"]) {
    assert.ok(spatialZonesSource.includes(humanTitle), `missing CodeGen human-first zone title: ${humanTitle}`);
  }
  for (const humanTitle of ["The world", "The people", "The scenes", "How it plays", "The objects", "The sound", "The preview", "What's ready to export"]) {
    assert.ok(spatialZonesSource.includes(humanTitle), `missing Titan human-first zone title: ${humanTitle}`);
  }
  for (const humanTitle of ["The object", "Its parts", "What it's made of", "How precise it must be", "The shopping list", "Will it survive?", "How it would be made", "What still needs proof"]) {
    assert.ok(spatialZonesSource.includes(humanTitle), `missing Fabrication human-first zone title: ${humanTitle}`);
  }
  for (const example of ["Show me what users see", "Open the part that controls login", "Explain where the data lives", "Make the app easier to use", "Build the first screen", "Check if it's working"]) {
    assert.ok(codegenEditorWorkspaceSource.includes(example), `missing CodeGen human-first voice example: ${example}`);
  }
  for (const example of ["Make the world darker", "Show me the main character", "Build a parkour level", "Preview the scene", "Change the music", "What is missing before export?"]) {
    assert.ok(titanEditorWorkspaceSource.includes(example), `missing Titan human-first voice example: ${example}`);
  }
  for (const example of ["Show me the object", "Explain this part", "Change the material", "Will it survive stress?", "What do I need to buy?", "Can this be manufactured yet?"]) {
    assert.ok(fabricationEditorWorkspaceSource.includes(example), `missing Fabrication human-first voice example: ${example}`);
  }
  for (const example of ["What do we know?", "What are we guessing?", "Show the source", "What conflicts?", "Can I trust this?", "What is missing?"]) {
    assert.ok(evidenceEditorWorkspaceSource.includes(example), `missing Evidence human-first voice example: ${example}`);
  }
  assert.ok(editorInspectorSource.includes("plainEnglish") && editorInspectorSource.includes("technicalSections") && editorInspectorSource.includes("Technical details"), "EditorInspector must support a plain-English lead section and collapsible technical details");
  for (const [file, name] of [[codegenEditorWorkspaceSource, "CodeGenEditorWorkspace"], [titanEditorWorkspaceSource, "TitanEditorWorkspace"], [fabricationEditorWorkspaceSource, "FabricationEditorWorkspace"]] as const) {
    assert.ok(file.includes("plainEnglish={plainEnglish}") && file.includes("technicalSections={technicalSections}"), `${name} must pass plainEnglish and technicalSections to EditorInspector`);
  }
  assert.ok(codegenEditorWorkspaceSource.includes("solomon-app-preview-mock"), "CodeGenEditorWorkspace must render a central app/product preview mock");
  assert.ok(cssSource.includes(".solomon-app-preview-mock"), "styles.css must style the app preview mock");
  assert.ok(!dashboard.includes("MANUFACTURING_READY"), "no forbidden manufacturing-ready marker should leak into dashboard content");
}

// Mission Execution System validation markers — Solomon as governed
// teacher/planner/execution system, not isolated dashboard panels.
{
  const dashboard = readFileSync("app/src/dashboard/components/SolomonDashboardContent.tsx", "utf8");
  const holoConfigSource = readFileSync("app/src/dashboard/solomonHolographicUiConfig.ts", "utf8");
  const missionExecutionModel = readFileSync("app/src/dashboard/missionExecutionModel.ts", "utf8");
  const missionExecutionView = readFileSync("app/src/dashboard/components/MissionExecutionView.tsx", "utf8");
  const missionNodeActivationMap = readFileSync("app/src/dashboard/components/MissionNodeActivationMap.tsx", "utf8");
  const solomonTeachingPanel = readFileSync("app/src/dashboard/components/SolomonTeachingPanel.tsx", "utf8");
  const goalToExecutionTimeline = readFileSync("app/src/dashboard/components/GoalToExecutionTimeline.tsx", "utf8");
  const governedNextActionPanel = readFileSync("app/src/dashboard/components/GovernedNextActionPanel.tsx", "utf8");
  const projectTwinMissionCard = readFileSync("app/src/dashboard/components/ProjectTwinMissionCard.tsx", "utf8");
  const buildTreeMissionCard = readFileSync("app/src/dashboard/components/BuildTreeMissionCard.tsx", "utf8");
  const nodeStatusBadge = readFileSync("app/src/dashboard/components/NodeStatusBadge.tsx", "utf8");
  const kingmakerBoundaryCard = readFileSync("app/src/dashboard/components/KingmakerBoundaryCard.tsx", "utf8");

  for (const path of [
    "app/src/dashboard/missionExecutionModel.ts",
    "app/src/dashboard/components/MissionExecutionView.tsx",
    "app/src/dashboard/components/MissionNodeActivationMap.tsx",
    "app/src/dashboard/components/SolomonTeachingPanel.tsx",
    "app/src/dashboard/components/GoalToExecutionTimeline.tsx",
    "app/src/dashboard/components/GovernedNextActionPanel.tsx",
    "app/src/dashboard/components/ProjectTwinMissionCard.tsx",
    "app/src/dashboard/components/BuildTreeMissionCard.tsx",
    "app/src/dashboard/components/NodeStatusBadge.tsx",
    "app/src/dashboard/components/KingmakerBoundaryCard.tsx",
  ]) assert.ok(existsSync(path), `mission execution artifact missing ${path}`);

  for (const [file, name] of [
    [missionExecutionView, "MissionExecutionView"],
    [missionNodeActivationMap, "MissionNodeActivationMap"],
    [solomonTeachingPanel, "SolomonTeachingPanel"],
    [goalToExecutionTimeline, "GoalToExecutionTimeline"],
    [governedNextActionPanel, "GovernedNextActionPanel"],
    [projectTwinMissionCard, "ProjectTwinMissionCard"],
    [buildTreeMissionCard, "BuildTreeMissionCard"],
    [nodeStatusBadge, "NodeStatusBadge"],
    [kingmakerBoundaryCard, "KingmakerBoundaryCard"],
  ] as const) {
    assert.ok(file.includes(`export function ${name}`), `${name} must be exported`);
  }

  for (const selector of [
    "mission-execution-view",
    "mission-node-activation-map",
    "solomon-teaching-panel",
    "goal-to-execution-timeline",
    "governed-next-action-panel",
    "project-twin-mission-card",
    "build-tree-mission-card",
    "node-status-badge",
    "kingmaker-boundary-card",
  ]) assert.ok(holoConfigSource.includes(selector), `mission execution selector missing from solomonHolographicUiConfig.ts: ${selector}`);

  assert.ok(
    missionExecutionView.includes("<GoalToExecutionTimeline")
      && missionExecutionView.includes("<SolomonTeachingPanel")
      && missionExecutionView.includes("<MissionNodeActivationMap")
      && missionExecutionView.includes("<ProjectTwinMissionCard")
      && missionExecutionView.includes("<BuildTreeMissionCard")
      && missionExecutionView.includes("<GovernedNextActionPanel")
      && missionExecutionView.includes("<KingmakerBoundaryCard"),
    "MissionExecutionView must compose every mission-execution sub-component",
  );
  assert.ok(dashboard.includes("<MissionExecutionView"), "MissionExecutionView must be mounted in SolomonDashboardContent");

  for (const modelMarker of ["export type MissionNodeKey", "export type NodeActivationState", "export interface MissionState", "WEB_APP_BUILD_MISSION", "INVESTMENT_STRATEGY_MISSION", "MISSION_STATES"]) {
    assert.ok(missionExecutionModel.includes(modelMarker), `missionExecutionModel.ts missing required marker: ${modelMarker}`);
  }
  assert.ok(missionExecutionModel.includes("'web-app-build'") && missionExecutionModel.includes("'investment-strategy'"), "missionExecutionModel.ts must define both required demo mission states");
  assert.ok(kingmakerBoundaryCard.includes("KINGMAKER_BOUNDARY_COPY"), "KingmakerBoundaryCard must render the shared Kingmaker boundary copy constant");
  assert.ok(missionExecutionModel.includes("Kingmaker is a separate future master/admin program. I do not control Kingmaker."), "missionExecutionModel.ts must define the required Kingmaker boundary copy");
  assert.ok(!missionExecutionModel.includes("Kingmaker is complete") && !missionExecutionModel.includes("Kingmaker is active"), "Solomon must never claim Kingmaker completion or activation");
}
