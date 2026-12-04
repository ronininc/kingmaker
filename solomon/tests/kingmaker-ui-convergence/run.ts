import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";

const read = (file: string) => readFileSync(file, "utf8");
const legacyShell = "app/src/components/SolomonOSShell.tsx";
const foundation = read("app/src/components/SolomonDashboardFoundation.tsx");
const dashboard = read("app/src/dashboard/components/SolomonDashboardContent.tsx");
const titanStudio = read("app/src/dashboard/components/TitanStudioWorkspace.tsx");
const titanMedia = read("app/src/dashboard/components/TitanMediaConstruction.tsx");
const kingmakerBoundary = read("app/src/dashboard/components/KingmakerBoundaryCard.tsx");
const missionExecution = read("app/src/dashboard/components/MissionExecutionView.tsx");
const ecosystem = read("app/src/dashboard/nodeEcosystemStatus.ts");
const executionModel = read("app/src/dashboard/missionExecutionModel.ts");
const selectors = read("app/src/dashboard/solomonHolographicUiConfig.ts");
const css = read("app/src/styles.css");

assert.equal(existsSync(legacyShell), false, "retired monolithic shell must not return");

for (const marker of [
  "SolomonDashboardFoundation",
  "Decision Console",
  "CodeGen / Build Software",
  "Titan renderer (internal)",
  "Fabrication / Make Real",
  "solomon-app-frame",
  "solomon-sidebar",
])
  assert.ok(foundation.includes(marker), `canonical foundation marker missing: ${marker}`);
const primaryNav = foundation.slice(foundation.indexOf("const NAV_ITEMS"), foundation.indexOf("const PROFILE"));
assert.ok(!primaryNav.includes("Titan") && !primaryNav.includes("Explore"), "Titan/Explore must stay internal to the shared Evidence Square");

for (const marker of [
  "TitanStudioWorkspace",
  "FabricationStudioWorkspace",
  "FabricationLiveDigitalTwin",
  "Manufacturing not proven",
  "CAD not verified",
])
  assert.ok(dashboard.includes(marker), `dashboard engine integration missing: ${marker}`);

for (const marker of [
  "TitanMediaProductionPanel",
  "TitanWorldDigitalTwinPanel",
  "TitanNaturalLanguageDirectionPanel",
  "TitanKingmakerHandoffPanel",
])
  assert.ok(titanStudio.includes(marker), `Titan studio panel missing: ${marker}`);

for (const marker of [
  "data-titan-capabilities-state",
  "data-titan-production-state",
  "data-titan-artifact-produced",
  "Kingmaker handoff (deferred)",
  "Publish to Kingmaker (deferred)",
  "requires build, test, and export proof",
])
  assert.ok(titanMedia.includes(marker), `Titan truth boundary missing: ${marker}`);

assert.ok(kingmakerBoundary.includes("KingmakerBoundaryCard"));
assert.ok(missionExecution.includes("<KingmakerBoundaryCard"));
assert.ok(executionModel.includes("Kingmaker is a separate future master/admin program"));
assert.ok(executionModel.includes("I do not control Kingmaker"));
assert.ok(executionModel.includes("explicitly authorized"));

for (const nodeName of [
  "Solomon Runtime",
  "CodeGen",
  "Fabrication",
  "CRM",
  "Titan",
  "Kingmaker",
])
  assert.ok(ecosystem.includes(nodeName), `ecosystem node missing: ${nodeName}`);
assert.ok(ecosystem.includes("BLOCKED"), "unproven engine states must remain visible");
assert.ok(selectors.includes("titanKingmakerHandoff"));
assert.ok(selectors.includes("kingmakerBoundaryCard"));

const governedSources = [titanStudio, titanMedia, kingmakerBoundary, executionModel].join("\n");
assert.ok(!/\brobot\b|\bsoldier\b|\bmech\b/i.test(governedSources), "Titan must not be presented as combat hardware");
assert.ok(!/deploy Titan|autonomous execution|Titan online as combat/i.test(governedSources), "Titan must not claim autonomous execution");

for (const cssClass of [
  "solomon-app-frame",
  "solomon-kingmaker-boundary-card",
  "solomon-titan-panel",
  "solomon-titan-media__result",
  "solomon-titan-kingmaker__log",
])
  assert.ok(css.includes(cssClass), `convergence CSS missing: ${cssClass}`);

console.log("Kingmaker, Solomon, and Titan modular UI convergence validation passed");
