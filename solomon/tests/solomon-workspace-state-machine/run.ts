import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";

const read = (file: string) => readFileSync(file, "utf8");
const legacyShell = "app/src/components/SolomonOSShell.tsx";
const foundation = read("app/src/components/SolomonDashboardFoundation.tsx");
const missionStore = read("app/src/dashboard/activeMissionStore.ts");
const missionSurface = read("app/src/dashboard/components/ActiveMissionSurface.tsx");
const intake = read("app/src/dashboard/components/MissionIntakeFlow.tsx");
const idle = read("app/src/dashboard/components/SolomonCleanIdleState.tsx");
const dashboard = read("app/src/dashboard/components/SolomonDashboardContent.tsx");
const app = read("app/src/App.tsx");
const answerSurface = read("app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx");
const globalVoiceUi = read("app/src/dashboard/globalVoiceUiCommand.ts");
const css = read("app/src/styles.css");

assert.equal(existsSync(legacyShell), false, "retired SolomonOSShell must stay retired");

// Internal mission-mode derivation remains available to runtime producers. The
// old shell that presented it as another destination must not be mounted.
for (const marker of [
  "export function SolomonDashboardFoundation",
  "const NAV_ITEMS",
  "solomon-app-frame",
  "solomon-sidebar",
  "commandComposer",
])
  assert.ok(foundation.includes(marker), `canonical shell marker missing: ${marker}`);

for (const lifecycle of [
  "routeActiveMission",
  "updateActiveMission",
  "setMissionEvidence",
  "setMissionConnector",
  "clearActiveMission",
  "consumeMission",
  "isMissionConsumed",
  "deriveActiveMode",
])
  assert.ok(missionStore.includes(`export function ${lifecycle}`), `mission lifecycle function missing: ${lifecycle}`);
assert.ok(missionStore.includes("snapshot: ActiveMissionSnapshot") || missionStore.includes("let snapshot: ActiveMissionSnapshot"));
assert.ok(missionStore.includes("{ mission: null, evidence: null, connector: null }"));

for (const marker of [
  "DecisionConsoleShapeshiftShell",
  "deriveActiveMode(mission)",
  "data-active-mode={mode}",
  "data-active-node={node}",
  "ActiveMissionBanner",
  "mission.currentPhase",
  "carriedUserCommand",
  "ActiveWorkspaceSurface",
  "DecisionConsoleEvidencePanel",
])
  assert.ok(missionSurface.includes(marker), `live shapeshift marker missing: ${marker}`);
assert.ok(!app.includes("DecisionConsoleShapeshiftShell") && !app.includes("ActiveWorkspaceSurface"), "duplicate mission shell must not be mounted by App");
assert.ok(answerSurface.includes('data-engine-result-surface') && answerSurface.includes('data-live-evidence-wall="true"'), "engine output must render through the shared Evidence Square");
for (const engine of ["titan", "blender", "godot", "codegen", "fabrication"])
  assert.ok(globalVoiceUi.includes(engine), `global voice result routing missing ${engine}`);

assert.ok(intake.includes("type IntakeStage = 'understanding' | 'gathering' | 'evidence-ready'"));
for (const marker of [
  "EvidenceConfirmationWall",
  "onConfirm={() => setConfirmed(true)}",
  "confirmed ?",
  "requestAnimationFrame",
  "renderIdle",
  "renderActive",
  "Nothing executes without your confirmation.",
])
  assert.ok(intake.includes(marker), `mission intake state missing: ${marker}`);
assert.ok(!intake.includes("setTimeout("), "mission intake must not use artificial wait timers");
assert.ok(idle.includes("Nothing executes without your confirmation."));

for (const marker of [
  "SolomonCleanIdleState",
  "MissionIntakeFlow",
  "consumeMission",
  "isMissionConsumed",
  "TitanStudioWorkspace",
  "CodeGenBuildStudioWorkspace",
  "FabricationStudioWorkspace",
])
  assert.ok(dashboard.includes(marker), `dashboard mission integration missing: ${marker}`);

for (const cssClass of [
  "solomon-app-frame",
  "solomon-clean-idle",
  "solomon-mission-active",
  "solomon-mission-banner",
  "prefers-reduced-motion",
])
  assert.ok(css.includes(cssClass), `canonical workspace CSS missing: ${cssClass}`);

const canonicalSource = [foundation, missionStore, missionSurface, intake, idle, dashboard].join("\n");
assert.ok(!canonicalSource.includes("Good evening"));
assert.ok(!canonicalSource.includes("How can I command excellence"));

console.log("canonical Solomon mission state-machine validation passed");
