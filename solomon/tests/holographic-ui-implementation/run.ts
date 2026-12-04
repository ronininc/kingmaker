import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

const componentFiles = [
  "app/src/components/SolomonDashboardFoundation.tsx",
  "app/src/dashboard/components/HolographicWorkspace.tsx",
  "app/src/dashboard/components/HolographicOrb.tsx",
  "app/src/dashboard/components/EvidenceGraphCanvas.tsx",
  "app/src/dashboard/components/GlobalSolomonCommandComposer.tsx",
  "app/src/dashboard/components/TwinContextRail.tsx",
  "app/src/dashboard/components/ModuleModeOverlay.tsx",
  "app/src/dashboard/components/ReadinessTruthBadge.tsx",
  "app/src/dashboard/components/OperatorEditPanel.tsx",
  "app/src/dashboard/components/SolomonLogoMark.tsx",
  "app/src/dashboard/components/GameCreationWorkflowPreview.tsx",
  "app/src/dashboard/components/SpatialTwinWorkspace.tsx",
  "app/src/dashboard/components/SelectableWorkspaceZone.tsx",
  "app/src/dashboard/components/WorkspaceZoneInspector.tsx",
  "app/src/dashboard/components/FileFunctionExplainer.tsx",
  "app/src/dashboard/components/DependencyLine.tsx",
  "app/src/dashboard/components/VoiceSelectionRouter.tsx",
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
  "app/src/dashboard/components/MissionExecutionView.tsx",
  "app/src/dashboard/components/MissionNodeActivationMap.tsx",
  "app/src/dashboard/components/SolomonTeachingPanel.tsx",
  "app/src/dashboard/components/GoalToExecutionTimeline.tsx",
  "app/src/dashboard/components/GovernedNextActionPanel.tsx",
  "app/src/dashboard/components/ProjectTwinMissionCard.tsx",
  "app/src/dashboard/components/BuildTreeMissionCard.tsx",
  "app/src/dashboard/components/NodeStatusBadge.tsx",
  "app/src/dashboard/components/KingmakerBoundaryCard.tsx",
];

for (const file of componentFiles) {
  assert.ok(existsSync(file), `component file missing: ${file}`);
}
assert.ok(existsSync("app/src/dashboard/solomonHolographicUiConfig.ts"), "visual config file missing");
assert.ok(existsSync("app/src/dashboard/holographicMockData.ts"), "mock data file missing");
assert.ok(existsSync("app/src/dashboard/evidenceGraphAdapters.ts"), "evidence graph adapters file missing");
assert.ok(existsSync("app/src/dashboard/spatialTwinZones.ts"), "spatial twin zones data file missing");
assert.ok(existsSync("app/src/dashboard/missionExecutionModel.ts"), "mission execution model data file missing");

const config = read("app/src/dashboard/solomonHolographicUiConfig.ts");
const mockData = read("app/src/dashboard/holographicMockData.ts");
const adapters = read("app/src/dashboard/evidenceGraphAdapters.ts");
const spatialZones = read("app/src/dashboard/spatialTwinZones.ts");
const dashboardContent = read("app/src/dashboard/components/SolomonDashboardContent.tsx");
const appSource = read("app/src/App.tsx");
const shell = read("app/src/components/SolomonDashboardFoundation.tsx");
const workspace = read("app/src/dashboard/components/HolographicWorkspace.tsx");
const graphCanvas = read("app/src/dashboard/components/EvidenceGraphCanvas.tsx");
const voiceDock = read("app/src/dashboard/components/GlobalSolomonCommandComposer.tsx");
const twinRail = read("app/src/dashboard/components/TwinContextRail.tsx");
const gameWorkflow = read("app/src/dashboard/components/GameCreationWorkflowPreview.tsx");
const spatialTwinWorkspace = read("app/src/dashboard/components/SpatialTwinWorkspace.tsx");
const selectableZone = read("app/src/dashboard/components/SelectableWorkspaceZone.tsx");
const zoneInspector = read("app/src/dashboard/components/WorkspaceZoneInspector.tsx");
const dependencyLine = read("app/src/dashboard/components/DependencyLine.tsx");
const voiceRouter = read("app/src/dashboard/components/VoiceSelectionRouter.tsx");
const editorShell = read("app/src/dashboard/components/SolomonEditorShell.tsx");
const editorViewport = read("app/src/dashboard/components/EditorViewport.tsx");
const editorOutliner = read("app/src/dashboard/components/EditorOutliner.tsx");
const editorInspector = read("app/src/dashboard/components/EditorInspector.tsx");
const editorContentBrowser = read("app/src/dashboard/components/EditorContentBrowser.tsx");
const editorTimeline = read("app/src/dashboard/components/EditorTimeline.tsx");
const codegenEditorWorkspace = read("app/src/dashboard/components/CodeGenEditorWorkspace.tsx");
const titanEditorWorkspace = read("app/src/dashboard/components/TitanEditorWorkspace.tsx");
const fabricationEditorWorkspace = read("app/src/dashboard/components/FabricationEditorWorkspace.tsx");
const evidenceEditorWorkspace = read("app/src/dashboard/components/EvidenceEditorWorkspace.tsx");
const missionExecutionView = read("app/src/dashboard/components/MissionExecutionView.tsx");
const missionNodeActivationMap = read("app/src/dashboard/components/MissionNodeActivationMap.tsx");
const solomonTeachingPanel = read("app/src/dashboard/components/SolomonTeachingPanel.tsx");
const goalToExecutionTimeline = read("app/src/dashboard/components/GoalToExecutionTimeline.tsx");
const governedNextActionPanel = read("app/src/dashboard/components/GovernedNextActionPanel.tsx");
const projectTwinMissionCard = read("app/src/dashboard/components/ProjectTwinMissionCard.tsx");
const buildTreeMissionCard = read("app/src/dashboard/components/BuildTreeMissionCard.tsx");
const nodeStatusBadge = read("app/src/dashboard/components/NodeStatusBadge.tsx");
const kingmakerBoundaryCard = read("app/src/dashboard/components/KingmakerBoundaryCard.tsx");
const missionExecutionModel = read("app/src/dashboard/missionExecutionModel.ts");
const css = read("app/src/styles.css");

function main() {
  // Config exposes selector constants and per-module accent config for every module, including
  // the preview-only CRM/Merchant/Operations subsystems.
  for (const moduleKey of ["decision", "evidence", "codegen", "fabrication", "titan", "history", "settings", "crm", "merchant", "operations"]) {
    assert.ok(config.includes(`${moduleKey}:`), `holographic UI config missing module: ${moduleKey}`);
  }

  // Decision Console is the primary high-fidelity mock and must mount the holographic workspace.
  assert.ok(dashboardContent.includes("HOLOGRAPHIC_MODULE_CONFIG.decision"), "Decision Console must mount the decision module config");
  assert.ok(dashboardContent.includes("HOLOGRAPHIC_INTERFACE_SELECTORS.decisionWorkspace"), "Decision Console must reference the shared decision workspace selector constant");
  assert.ok(config.includes("decision-console-holographic-workspace"), "decision workspace selector literal must be defined in the shared config");

  // Evidence Dashboard reuses the exact same graph substrate component as every other module — no bespoke graph system.
  const workspaceMountCount = (dashboardContent.match(/<HolographicWorkspace/g) ?? []).length;
  assert.ok(workspaceMountCount >= 9, `expected HolographicWorkspace mounted across at least 9 dashboards/previews, found ${workspaceMountCount}`);
  for (const moduleKey of ["codegen", "fabrication", "titan", "history", "settings", "crm", "merchant", "operations"]) {
    assert.ok(dashboardContent.includes(`HOLOGRAPHIC_MODULE_CONFIG.${moduleKey}`), `${moduleKey} dashboard must mount the shared holographic workspace`);
  }

  // evidenceGraphAdapters.ts is the real seam SolomonDashboardContent calls (not decorative).
  for (const adapterFn of ["decisionConsoleGraphAdapter", "evidenceDashboardGraphAdapter", "codegenGraphAdapter", "fabricationGraphAdapter", "titanGraphAdapter", "historyGraphAdapter", "settingsGraphAdapter", "crmGraphAdapter", "merchantGraphAdapter", "operationsGraphAdapter"]) {
    assert.ok(adapters.includes(`export function ${adapterFn}`), `evidenceGraphAdapters.ts must export ${adapterFn}`);
    assert.ok(dashboardContent.includes(`${adapterFn}()`), `SolomonDashboardContent must call ${adapterFn}()`);
  }

  // Named node/edge components required by the Evidence/Twin Graph Engine spec.
  for (const componentName of ["EvidenceNode", "UnknownNode", "ProofGateNode", "RelationshipEdge", "TwinNode", "SourceCardNode"]) {
    assert.ok(graphCanvas.includes(`export function ${componentName}`), `EvidenceGraphCanvas.tsx must export ${componentName}`);
  }

  // Digital Twin render stack and Build Tree runtime board selectors must be wired onto the
  // existing Project Twin / Build Tree panels (reused, not rebuilt).
  assert.ok(dashboardContent.includes("digital-twin-render-stack") || dashboardContent.includes("HOLOGRAPHIC_INTERFACE_SELECTORS.digitalTwinRenderStack"), "digital-twin-render-stack selector missing");
  assert.ok(dashboardContent.includes("build-tree-runtime-board") || dashboardContent.includes("HOLOGRAPHIC_INTERFACE_SELECTORS.buildTreeRuntimeBoard"), "build-tree-runtime-board selector missing");

  // Proof ledger must not dominate the interface: it is collapsed by default, not
  // unconditional top-of-page content ahead of Mission Center / the evidence graph.
  assert.ok(!/return <><ReadmeScopeFlagshipCompletionCommandCenter \/><HomeDashboard/.test(dashboardContent), "proof ledger command center must not render as unconditional top content before HomeDashboard");
  assert.ok(/defaultOpen=\{false\}[^]{0,400}ReadmeScopeFlagshipCompletionCommandCenter/.test(dashboardContent), "proof ledger command center must be inside a defaultOpen={false} collapsible panel");

  // Game creation voice workflow preview is visible in CodeGen and/or Titan and carries the required truth copy and node categories.
  assert.ok(dashboardContent.includes("GameCreationWorkflowPreview"), "game creation workflow preview must be mounted in the dashboard content");
  for (const truthLine of [
    "Inspiration is mechanics/system-level only; protected expression is not cloned.",
    "Final game is not claimed.",
    "Build/export proof is required before completion.",
  ]) {
    assert.ok(mockData.includes(truthLine), `game workflow truth copy missing: ${truthLine}`);
  }
  for (const mechanicId of ["mech-sprint", "mech-vault", "mech-climb", "mech-wallrun", "mech-slide", "mech-momentum", "mech-fallrecovery", "mech-routereading"]) {
    assert.ok(mockData.includes(mechanicId), `game workflow mechanics node missing: ${mechanicId}`);
  }
  for (const techId of ["tech-fpcontroller", "tech-collision", "tech-physics", "tech-animstate", "tech-blockout", "tech-checkpoint", "tech-traversalvalidation"]) {
    assert.ok(mockData.includes(techId), `game workflow technical node missing: ${techId}`);
  }
  for (const missingId of ["missing-engine", "missing-artstyle", "missing-story", "missing-platform", "missing-multiplayer", "missing-assetsource"]) {
    assert.ok(mockData.includes(missingId), `game workflow missing-decision node missing: ${missingId}`);
  }
  for (const gateId of ["gate-prototype-plan", "gate-architecture", "gate-file-plan", "gate-tests", "gate-scaffold"]) {
    assert.ok(mockData.includes(gateId), `game workflow proof gate missing: ${gateId}`);
  }
  assert.ok(mockData.includes("operator-deferred") || mockData.toLowerCase().includes("operator-deferred"), "story must be represented as operator-deferred");

  // The one production shell carries Solomon's own identity. The retired
  // SolomonOSShell must not be recreated as duplicate chrome just to satisfy
  // this proof.
  assert.ok(shell.includes("SOLOMON OS") && shell.includes("brand.productLine"), "SolomonDashboardFoundation must place Solomon's own brand identity");
  assert.ok(!shell.toLowerCase().includes("bagel") && !workspace.toLowerCase().includes("bagel"), "no third-party assistant mark name may appear");

  // Voice command dock — governed, no auto-execution claim.
  assert.ok(voiceDock.includes('data-testid="solomon-voice-dock"') && voiceDock.includes("onGovernedTurn"));
  assert.ok(config.includes("Voice commands the workspace. Governance controls execution."));
  assert.ok(!voiceDock.includes("api.runtimeExecute") && !voiceDock.includes("executeConnectorOperation"));

  // The shared graph rail still exposes the technical truth detail, while the
  // one production shell owns the operator-facing Project Twin/readiness rail.
  assert.ok(twinRail.includes("Truth Envelope") && twinRail.includes("Proof Ledger") && twinRail.includes("Readiness Gates"));
  // EVIDENCE-BOX-ONLY UX: the shell must NOT render a persistent floating rail/card — every
  // user-facing surface renders inside an evidence box. The shell anchors the active Project Twin
  // as a DATA BINDING (data-active-project-twin), not visible chrome; the Project Twin surface
  // itself renders inside the evidence-box surface, not a side rail.
  assert.ok(shell.includes("data-active-project-twin"), "SolomonDashboardFoundation must anchor the active Project Twin as a data binding (no floating rail — evidence-box-only UX)");
  assert.ok(!shell.includes("solomon-right-rail"), "SolomonDashboardFoundation must NOT mount a floating right rail (every display goes inside an evidence box)");

  // No unconditional readiness/completion claims anywhere in the new surfaces.
  const allNewSource = [config, mockData, dashboardContent, appSource, shell, workspace, graphCanvas, voiceDock, twinRail, gameWorkflow, spatialZones, spatialTwinWorkspace, selectableZone, zoneInspector, dependencyLine, voiceRouter, missionExecutionView, missionNodeActivationMap, solomonTeachingPanel, goalToExecutionTimeline, governedNextActionPanel, projectTwinMissionCard, buildTreeMissionCard, nodeStatusBadge, kingmakerBoundaryCard, missionExecutionModel].join("\n");
  for (const forbidden of ["Ready to manufacture", "All systems operational", "All connected apps green", "Final game is complete", "Game is complete", "Render complete", "Manufacturing ready"]) {
    assert.ok(!allNewSource.includes(forbidden), `forbidden unconditional claim present: ${forbidden}`);
  }

  // Spatial Twin Workspace: CodeGen/Titan/Fabrication editor workspaces
  // each embed the 8-zone voice-selectable construction workbench inside
  // their own viewport (composition now lives in the editor workspace
  // component files, not directly in SolomonDashboardContent).
  assert.ok(codegenEditorWorkspace.includes("<SpatialTwinWorkspace") && codegenEditorWorkspace.includes("zones={CODEGEN_ZONES}"), "CodeGenEditorWorkspace must mount SpatialTwinWorkspace with CODEGEN_ZONES");
  assert.ok(titanEditorWorkspace.includes("<SpatialTwinWorkspace") && titanEditorWorkspace.includes("zones={TITAN_ZONES}"), "TitanEditorWorkspace must mount SpatialTwinWorkspace with TITAN_ZONES");
  assert.ok(fabricationEditorWorkspace.includes("<SpatialTwinWorkspace") && fabricationEditorWorkspace.includes("zones={FABRICATION_ZONES}"), "FabricationEditorWorkspace must mount SpatialTwinWorkspace with FABRICATION_ZONES");
  assert.ok(dashboardContent.includes("legacy graph engine"), "legacy EvidenceGraphCanvas graph must remain reachable (collapsed), not deleted");

  // Editor-shell model: Solomon must feel like a construction editor
  // (viewport + outliner + inspector + content browser + timeline + voice
  // dock), not a dashboard. Every editor workspace composes all 5 shared
  // slots and is actually mounted in the dashboard.
  for (const [file, name] of [
    [codegenEditorWorkspace, "CodeGenEditorWorkspace"],
    [titanEditorWorkspace, "TitanEditorWorkspace"],
    [fabricationEditorWorkspace, "FabricationEditorWorkspace"],
    [evidenceEditorWorkspace, "EvidenceEditorWorkspace"],
  ] as const) {
    assert.ok(file.includes("<SolomonEditorShell"), `${name} must mount SolomonEditorShell`);
    assert.ok(file.includes("EditorViewport"), `${name} must use EditorViewport`);
    assert.ok(file.includes("EditorOutliner"), `${name} must use EditorOutliner`);
    assert.ok(file.includes("EditorInspector"), `${name} must use EditorInspector`);
    assert.ok(file.includes("EditorContentBrowser"), `${name} must use EditorContentBrowser`);
    assert.ok(file.includes("EditorTimeline"), `${name} must use EditorTimeline`);
    assert.ok(file.includes("VoiceSelectionRouter"), `${name} must mount a VoiceSelectionRouter voice dock`);
    assert.ok(dashboardContent.includes(`<${name}`), `${name} must be mounted in SolomonDashboardContent`);
  }
  for (const [file, name] of [[editorShell, "SolomonEditorShell"], [editorViewport, "EditorViewport"], [editorOutliner, "EditorOutliner"], [editorInspector, "EditorInspector"], [editorContentBrowser, "EditorContentBrowser"], [editorTimeline, "EditorTimeline"]] as const) {
    assert.ok(file.includes(`export function ${name}`), `${name} must be exported`);
  }
  assert.ok(!spatialTwinWorkspace.includes("<VoiceSelectionRouter"), "SpatialTwinWorkspace must not duplicate the editor shell's voice dock (one voice dock per workspace)");
  assert.ok(dashboardContent.includes("decision-command-cockpit") || dashboardContent.includes("HOLOGRAPHIC_INTERFACE_SELECTORS.decisionCommandCockpit"), "Decision Console must carry the decision-command-cockpit selector");

  const codegenZoneTitles = ["Frontend UI", "Backend / API", "Data / Models", "Tests / Runtime", "Auth / Security", "Deployment / Package", "Requirements / Evidence", "Build Tree / Proof Gates"];
  for (const title of codegenZoneTitles) assert.ok(spatialZones.includes(title), `missing CodeGen zone: ${title}`);

  const titanZoneTitles = ["World / Lore", "Characters", "Scenes / Levels", "Gameplay Systems", "Assets / Props", "Audio / Music", "Render Queue / Preview", "Build / Export / Proof Gates"];
  for (const title of titanZoneTitles) assert.ok(spatialZones.includes(title), `missing Titan zone: ${title}`);

  const fabricationZoneTitles = ["CAD Model", "Components / Assembly", "Materials", "Tolerances", "BOM", "Simulation / Stress", "Toolpath / Process Plan", "Manufacturing Proof Gates"];
  for (const title of fabricationZoneTitles) assert.ok(spatialZones.includes(title), `missing Fabrication zone: ${title}`);

  for (const example of ["Open square one", "Explain backend API", "Show files for auth", "Open dependency line", "Generate frontend shell", "Run tests for this zone"]) {
    assert.ok(voiceRouter.includes(example), `missing voice selection example command: ${example}`);
  }

  for (const truthPhrase of ["Manufacturing Planning Readiness", "Engineering validation required", "CAD proof missing", "Toolpath proof missing", "Physical fabrication not started"]) {
    assert.ok(spatialZones.includes(truthPhrase), `missing Fabrication truth-boundary copy: ${truthPhrase}`);
  }

  // Voice command matcher for zone selection must never actually execute
  // generate/run/change/deploy verbs — only log proposals.
  assert.ok(spatialZones.includes("executed: false") && spatialZones.includes("never execute"), "zone voice command matcher must guarantee action verbs are proposal-only");

  // Human-first UX pass: nontechnical operators see human titles/plain
  // English first; technical labels are secondary/small and behind a
  // "Technical details" disclosure.
  assert.ok(spatialZones.includes("humanTitle") && spatialZones.includes("humanSummary") && spatialZones.includes("humanExplainer"), "SpatialZone must define humanTitle/humanSummary/humanExplainer");
  for (const humanTitle of ["What users see", "What the app does", "Where data lives", "Is it working?", "Who can access it?", "How it ships", "What you asked for", "What's safe to build next"]) {
    assert.ok(spatialZones.includes(humanTitle), `missing CodeGen human-first zone title: ${humanTitle}`);
  }
  for (const humanTitle of ["The world", "The people", "The scenes", "How it plays", "The objects", "The sound", "The preview", "What's ready to export"]) {
    assert.ok(spatialZones.includes(humanTitle), `missing Titan human-first zone title: ${humanTitle}`);
  }
  for (const humanTitle of ["The object", "Its parts", "What it's made of", "How precise it must be", "The shopping list", "Will it survive?", "How it would be made", "What still needs proof"]) {
    assert.ok(spatialZones.includes(humanTitle), `missing Fabrication human-first zone title: ${humanTitle}`);
  }
  for (const example of ["Show me what users see", "Open the part that controls login", "Explain where the data lives", "Make the app easier to use", "Build the first screen", "Check if it's working"]) {
    assert.ok(codegenEditorWorkspace.includes(example), `missing CodeGen human-first voice example: ${example}`);
  }
  for (const example of ["Make the world darker", "Show me the main character", "Build a parkour level", "Preview the scene", "Change the music", "What is missing before export?"]) {
    assert.ok(titanEditorWorkspace.includes(example), `missing Titan human-first voice example: ${example}`);
  }
  for (const example of ["Show me the object", "Explain this part", "Change the material", "Will it survive stress?", "What do I need to buy?", "Can this be manufactured yet?"]) {
    assert.ok(fabricationEditorWorkspace.includes(example), `missing Fabrication human-first voice example: ${example}`);
  }
  for (const example of ["What do we know?", "What are we guessing?", "Show the source", "What conflicts?", "Can I trust this?", "What is missing?"]) {
    assert.ok(evidenceEditorWorkspace.includes(example), `missing Evidence human-first voice example: ${example}`);
  }
  assert.ok(editorInspector.includes("plainEnglish") && editorInspector.includes("technicalSections") && editorInspector.includes("Technical details"), "EditorInspector must support a plain-English lead section and collapsible technical details");
  for (const [file, name] of [[codegenEditorWorkspace, "CodeGenEditorWorkspace"], [titanEditorWorkspace, "TitanEditorWorkspace"], [fabricationEditorWorkspace, "FabricationEditorWorkspace"]] as const) {
    assert.ok(file.includes("plainEnglish={plainEnglish}") && file.includes("technicalSections={technicalSections}"), `${name} must pass plainEnglish and technicalSections to EditorInspector`);
  }
  assert.ok(codegenEditorWorkspace.includes("solomon-app-preview-mock"), "CodeGenEditorWorkspace must render a central app/product preview mock");
  assert.ok(css.includes(".solomon-app-preview-mock"), "styles.css must style the app preview mock");

  // Mission Execution System — Solomon as governed teacher/planner/executor.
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
  for (const selector of ["mission-execution-view", "mission-node-activation-map", "solomon-teaching-panel", "goal-to-execution-timeline", "governed-next-action-panel", "project-twin-mission-card", "build-tree-mission-card", "node-status-badge", "kingmaker-boundary-card"]) {
    assert.ok(config.includes(selector), `missing mission-execution selector in solomonHolographicUiConfig.ts: ${selector}`);
  }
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
  assert.ok(dashboardContent.includes("<MissionExecutionView"), "MissionExecutionView must be mounted in SolomonDashboardContent");
  for (const modelMarker of ["export type MissionNodeKey", "export type NodeActivationState", "export interface MissionState", "WEB_APP_BUILD_MISSION", "INVESTMENT_STRATEGY_MISSION", "MISSION_STATES"]) {
    assert.ok(missionExecutionModel.includes(modelMarker), `missionExecutionModel.ts missing required marker: ${modelMarker}`);
  }
  assert.ok(missionExecutionModel.includes("'web-app-build'") && missionExecutionModel.includes("'investment-strategy'"), "missionExecutionModel.ts must define both required demo mission states");
  assert.ok(kingmakerBoundaryCard.includes("KINGMAKER_BOUNDARY_COPY"), "KingmakerBoundaryCard must render the shared Kingmaker boundary copy constant");
  assert.ok(missionExecutionModel.includes("Kingmaker is a separate future master/admin program. I do not control Kingmaker."), "missionExecutionModel.ts must define the required Kingmaker boundary copy");
  assert.ok(!allNewSource.includes("Kingmaker is complete") && !allNewSource.includes("Kingmaker is active"), "Solomon must never claim Kingmaker completion or activation");


  // ─── Clean idle + live Digital Twin workspace ─────────────────────────────
  const cleanIdleState = read("app/src/dashboard/components/SolomonCleanIdleState.tsx");
  const missionActiveWorkspace = read("app/src/dashboard/components/MissionActiveWorkspace.tsx");
  const activeNodeRail = read("app/src/dashboard/components/ActiveNodeRail.tsx");
  const liveDigitalTwinWorkspace = read("app/src/dashboard/components/LiveDigitalTwinWorkspace.tsx");
  const codegenLiveTwin = read("app/src/dashboard/components/CodegenLiveDigitalTwin.tsx");
  const titanLiveTwin = read("app/src/dashboard/components/TitanLiveDigitalTwin.tsx");
  const fabricationLiveTwin = read("app/src/dashboard/components/FabricationLiveDigitalTwin.tsx");
  const evidenceReportLiveTwin = read("app/src/dashboard/components/EvidenceReportLiveDigitalTwin.tsx");
  const investmentLiveTwin = read("app/src/dashboard/components/InvestmentLiveDigitalTwin.tsx");
  const advancedDiagnosticsPanel = read("app/src/dashboard/components/AdvancedDiagnosticsPanel.tsx");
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
  ]) {
    assert.ok(config.includes(selector), `missing live-twin selector in solomonHolographicUiConfig.ts: ${selector}`);
  }
  for (const [file, name] of [
    [cleanIdleState, "SolomonCleanIdleState"],
    [missionActiveWorkspace, "MissionActiveWorkspace"],
    [activeNodeRail, "ActiveNodeRail"],
    [liveDigitalTwinWorkspace, "LiveDigitalTwinWorkspace"],
    [codegenLiveTwin, "CodegenLiveDigitalTwin"],
    [titanLiveTwin, "TitanLiveDigitalTwin"],
    [fabricationLiveTwin, "FabricationLiveDigitalTwin"],
    [evidenceReportLiveTwin, "EvidenceReportLiveDigitalTwin"],
    [investmentLiveTwin, "InvestmentLiveDigitalTwin"],
    [advancedDiagnosticsPanel, "AdvancedDiagnosticsPanel"],
  ] as const) {
    assert.ok(file.includes(`export function ${name}`), `${name} must be exported`);
  }
  assert.ok(cleanIdleState.includes("What are we building, deciding, or investigating?"), "clean idle must ask the central question");
  assert.ok(cleanIdleState.includes("Nothing executes without your confirmation."), "clean idle must carry no-execution copy");
  assert.ok(activeNodeRail.includes("Tools are hidden until active."), "node rail must state tools are hidden until active");
  assert.ok(titanLiveTwin.includes("Preview simulation only — not a finished game."), "Titan live twin must carry preview-only copy");
  assert.ok(fabricationLiveTwin.includes("Manufacturing Planning Readiness only."), "Fabrication live twin must stay planning-readiness only");
  assert.ok(investmentLiveTwin.includes("I am teaching the decision, not executing a trade."), "Investment live twin must teach, not trade");
  assert.ok(evidenceReportLiveTwin.includes("No hidden internet.") && evidenceReportLiveTwin.includes("No uncited claims."), "Evidence report live twin must carry internet/citation copy");
  const missionIntakeFlow = read("app/src/dashboard/components/MissionIntakeFlow.tsx");
  assert.ok(dashboardContent.includes("<MissionIntakeFlow"), "Decision Console must mount MissionIntakeFlow");
  assert.ok(missionIntakeFlow.includes("<SolomonCleanIdleState") && missionIntakeFlow.includes("<MissionActiveWorkspace"), "MissionIntakeFlow must span idle through active workspace");
  assert.ok(missionIntakeFlow.includes("'understanding'") && missionIntakeFlow.includes("'gathering'") && missionIntakeFlow.includes("'evidence-ready'"), "intake must stage understanding -> gathering -> evidence-ready");
  // The active workspace is gated behind explicit confirmation: a `confirmed ?`
  // branch renders MissionActiveWorkspace, and the else branch is an
  // EvidenceConfirmationWall whose onConfirm sets confirmed via a user click.
  // (Updated from a fixed-distance regex, which broke when a `renderActive`
  // render-prop was interposed — the confirmation gate itself is unchanged.)
  assert.ok(
    /confirmed\s*\?[^]*<MissionActiveWorkspace/.test(missionIntakeFlow)
      && /EvidenceConfirmationWall[^]*onConfirm=\{\(\)\s*=>\s*setConfirmed\(true\)\}/.test(missionIntakeFlow),
    "active workspace must be gated behind explicit confirmation (confirmed ? <MissionActiveWorkspace> : <EvidenceConfirmationWall onConfirm={setConfirmed(true)}>)",
  );
  assert.ok(!/setTimeout\([^)]*setConfirmed/.test(missionIntakeFlow), "confirmation must be a user click, never a timer");
  for (const selector of ["mission-intake-flow", "orb-mission-intake", "evidence-confirmation-wall"]) {
    assert.ok(config.includes(selector), `missing intake selector in solomonHolographicUiConfig.ts: ${selector}`);
  }
  for (const name of ["CodegenLiveDigitalTwin", "TitanLiveDigitalTwin", "FabricationLiveDigitalTwin", "EvidenceReportLiveDigitalTwin"]) {
    assert.ok(dashboardContent.includes(`<${name}`), `${name} must be mounted on its dashboard`);
  }
  const titanStudio = read("app/src/dashboard/components/TitanStudioWorkspace.tsx");
  assert.ok(dashboardContent.includes('nodeLabel="Titan"') && dashboardContent.includes("<TitanStudioWorkspace"), "Titan must run the project-list intake flow into its studio");
  assert.ok(/<MissionIntakeFlow[^]{0,700}renderIdle=[^]{0,500}<NodeProjectList[^]{0,160}nodeLabel="Titan"[^]{0,700}renderActive=[^]{0,300}<TitanStudioWorkspace/.test(dashboardContent), "Titan must reuse the shared MissionIntakeFlow with the single-console project-list idle state");
  const titanMedia = read("app/src/dashboard/components/TitanMediaConstruction.tsx");
  assert.ok(titanMedia.includes("<TitanLiveDigitalTwin") && titanStudio.includes("<TitanEditorWorkspace"), "Titan studio must compose live twin (via pipeline) + construction editor");
  for (const name of ["TitanConceptInitiationPanel", "TitanProductionPipelinePanel", "TitanWorldDigitalTwinPanel", "TitanNaturalLanguageDirectionPanel", "TitanKingmakerHandoffPanel"]) {
    assert.ok(titanMedia.includes(`export function ${name}`) && titanStudio.includes(`<${name}`), `${name} must be exported and composed into the studio`);
  }
  assert.ok(titanMedia.includes("KINGMAKER_BOUNDARY_COPY"), "Kingmaker handoff must carry the shared boundary copy");
  for (const selector of ["titan-concept-initiation", "titan-production-pipeline", "titan-world-digital-twin", "titan-natural-language-direction", "titan-live-refactor-process", "titan-kingmaker-handoff"]) {
    assert.ok(config.includes(selector), `missing Titan media selector: ${selector}`);
  }
  for (const fabricated of ["BUILD STABLE", "144 FPS", "Ready for Transfer"]) {
    assert.ok(!titanStudio.includes(fabricated) && !titanMedia.includes(fabricated), `Titan studio must not fabricate: ${fabricated}`);
  }
  const codegenBuildStudio = read("app/src/dashboard/components/CodeGenBuildStudio.tsx");
  assert.ok(dashboardContent.includes('nodeLabel="CodeGen"') && dashboardContent.includes("<CodeGenBuildStudioWorkspace"), "CodeGen must stage project-list intake -> studio through the one command environment");
  assert.ok(codegenBuildStudio.includes("<VoiceWakeDock") && codegenBuildStudio.includes("<BuildTreeNarrator") && codegenBuildStudio.includes("<CodegenLiveDigitalTwin") && codegenBuildStudio.includes("<CodeGenEditorWorkspace"), "CodeGen studio must compose wake dock, narrator, live twin, editor");
  assert.ok(codegenBuildStudio.includes("Waking never executes anything."), "wake dock must never auto-execute");
  assert.ok(codegenBuildStudio.includes("humanExplainer") && codegenBuildStudio.includes("Regular updates (simulated)"), "narrator must explain plainly with simulated updates");
  for (const selector of ["codegen-build-idle-state", "codegen-build-studio-workspace", "voice-wake-dock", "build-tree-narrator"]) {
    assert.ok(config.includes(selector), `missing CodeGen studio selector: ${selector}`);
  }
  const assistantPresence = read("app/src/dashboard/components/SolomonAssistantPresence.tsx");
  const fabricationFlow = read("app/src/dashboard/components/FabricationStudioFlow.tsx");
  const evidenceFlow = read("app/src/dashboard/components/EvidenceResearchFlow.tsx");
  assert.ok(assistantPresence.includes("export function SolomonAssistantPresence") && assistantPresence.includes("export function AdviceSourcesPanel"), "assistant + advice sources must be exported");
  assert.ok(dashboardContent.includes("<SolomonAssistantPresence") && (dashboardContent.match(/\{assistant\}/g) ?? []).length >= 8, "assistant must render on every dashboard page");
  assert.ok(assistantPresence.includes("onNavigate(target.dashboard)") && assistantPresence.includes("setShowSources(true)"), "assistant must navigate by voice and surface advice sources");
  assert.ok(assistantPresence.includes("LIVE_MISSION_INTAKE_EVIDENCE"), "advice sources must come from the shared evidence model");
  for (const [file, name] of [
    [fabricationFlow, "FabricationStudioWorkspace"],
    [evidenceFlow, "EvidenceResearchStudioWorkspace"],
  ] as const) {
    assert.ok(file.includes(`export function ${name}`) && dashboardContent.includes(`<${name}`), `${name} must be exported and mounted`);
  }
  assert.ok(dashboardContent.includes('nodeLabel="Fabrication"') && dashboardContent.includes('nodeLabel="Evidence"'), "Fabrication and Evidence must use their project-list idle states through the one command environment");
  assert.ok(fabricationFlow.includes("Manufacturing Planning Readiness only"), "Fabrication flow must keep planning-readiness copy");
  assert.ok(evidenceFlow.includes("No hidden internet.") && evidenceFlow.includes("No uncited claims.") && evidenceFlow.includes("<AdviceSourcesPanel"), "Evidence flow must keep citation copy and showcase advice sources");
  for (const selector of ["solomon-assistant-presence", "advice-evidence-sources", "fabrication-design-idle-state", "fabrication-studio-workspace", "evidence-research-idle-state", "evidence-research-studio-workspace"]) {
    assert.ok(config.includes(selector), `missing assistant/flow selector: ${selector}`);
  }
  const runtimeBridge = read("app/src/dashboard/solomonRuntimeUiBridge.ts");
  const narrator = read("app/src/dashboard/solomonNarrator.ts");
  const voiceCapture = read("app/src/dashboard/useSolomonVoiceCapture.ts");
  const capabilityTier = read("app/src/dashboard/capabilityTier.ts");
  const composer = read("app/src/dashboard/components/GlobalSolomonCommandComposer.tsx");
  // Retired: the separate SolomonVoiceRuntimePanel is NO LONGER MOUNTED. The ONE
  // voice+command environment is the command-bar composer (tagged
  // solomon-voice-dock), which owns capture (via the shared hook) and the
  // governed transcript gate. (The panel file's deletion is tracked as a
  // dedicated proof-migration follow-up.)
  assert.ok(!dashboardContent.includes("<SolomonVoiceRuntimePanel"), "Decision Console must not mount a separate voice-capture panel");
  assert.ok(composer.includes('data-testid="solomon-voice-dock"') && composer.includes("useSolomonVoiceCapture("), "the one dock is the command composer and owns capture");
  for (const selector of ["solomon-voice-runtime-panel", "transcript-review-gate", "decision-console-router", "source-backed-evidence-cards", "evidence-graph-preview", "connector-proposal-card", "adapter-readiness-board", "mission-audit-result", "active-node-workspace"]) {
    assert.ok(config.includes(selector), `missing runtime selector in config: ${selector}`);
  }
  assert.ok(voiceCapture.includes("webkitSpeechRecognition") && narrator.includes("SpeechSynthesisUtterance"), "voice loop must use real browser speech recognition + synthesis");
  assert.ok(runtimeBridge.includes("getConnectivityStatus") && runtimeBridge.includes("GOVERNED_ONLINE"), "evidence readiness must derive from the real connectivity runtime");
  assert.ok(runtimeBridge.includes("buildConnectorProposal") && runtimeBridge.includes("CONFIG_REQUIRED"), "actions must resolve to governed proposals with CONFIG_REQUIRED");
  assert.ok(!runtimeBridge.includes("executeConnectorOperation") && !composer.includes("executeConnectorOperation"), "the voice UI must not execute connector operations directly");
  assert.ok(capabilityTier.includes("TEXT_ONLY") && capabilityTier.includes("hardwareConcurrency"), "capability tiering must degrade gracefully on real hardware signals");
  assert.ok(titanStudio.includes("Preview simulation only — not a finished game."), "Titan studio must keep preview-only copy");
  for (const selector of ["titan-creation-idle-state", "titan-studio-workspace"]) {
    assert.ok(config.includes(selector), `missing Titan flow selector: ${selector}`);
  }
  assert.ok((dashboardContent.match(/<AdvancedDiagnosticsPanel/g) ?? []).length >= 5, "status/editor internals must live inside collapsed AdvancedDiagnosticsPanel sections");
  const calmSurfaces = [cleanIdleState, missionActiveWorkspace, activeNodeRail, liveDigitalTwinWorkspace, codegenLiveTwin, titanLiveTwin, fabricationLiveTwin, evidenceReportLiveTwin, investmentLiveTwin].join("\n");
  for (const leaked of ["EMPTY_STATE", "DISABLED_STATE", "LIVE_STATUS_REQUIRED", "CONFIG_HELD", "provider token required for internet"]) {
    assert.ok(!calmSurfaces.includes(leaked), `calm surface must not leak internal label: ${leaked}`);
  }
  for (const fabricated of ["ready to manufacture", "render complete", "final game complete", "deployed successfully"]) {
    assert.ok(!calmSurfaces.toLowerCase().includes(fabricated), `calm surface must not claim: ${fabricated}`);
  }

  console.log("holographic UI implementation runtime test PASS");
}

main();
