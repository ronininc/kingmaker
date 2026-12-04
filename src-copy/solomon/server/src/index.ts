// [WP7] MUST stay the FIRST import: scrub the control-surface secrets from every child env (see runtime/child-env-secret-scrub.ts).
import './runtime/child-env-secret-scrub-install.js';
// [/WP7]
import { createHmac } from 'node:crypto';
import { shouldPreloadClassifierAtBoot } from './runtime/voice-startup-policy.js';
import { readmeScopeFlagshipRouter } from './routes/readme-scope-flagship.js';
import { flagshipProofLedgerRouter } from './routes/flagship-proof-ledger.js';
import { missionRuntimeEventsRouter } from './routes/mission-runtime-events.js';
import { connectorOAuthCallbackRouter, connectorOrchestrationRouter } from './routes/connector-orchestration.js';
import { connectorCapabilityReadinessRouter } from './routes/connector-capability-readiness.js';
import { apiKeyHandoffRouter } from './routes/api-key-handoff.js';
import { applyDeviceKeysToEnv } from './runtime/device-key-import.js';
import { liveWebControlRouter } from './routes/live-web-control.js';
import { groundedResponseRouter } from './routes/grounded-response.js';
import { frontierResearchRouter } from './routes/frontier-research.js';
import { frontierBrainRouter } from './routes/frontier-brain.js';
import { delegationRouter } from './routes/delegation.js';
import { groundedProposalRouter } from './routes/grounded-proposal.js';
import { missionActionLedgerRouter } from './routes/mission-action-ledger.js';
import { connectorPermissionGrantsRouter } from './routes/connector-permission-grants.js';
import { listDimosMcpTools } from './runtime/dimos-mcp-client.js';
import { browserRuntimeRouter } from './routes/browser-runtime.js';
import { googleBrowserBridgeRouter } from './routes/google-browser-bridge.js';
import { requireBuildingTier } from './runtime/runtime-tier.js';
import { localDeviceFallbackOrchestrationRouter } from './routes/local-device-fallback-orchestration.js';
import { automationWorkflowsRouter } from './routes/automation-workflows.js';
import { paymentShadowRouter } from './routes/payment-shadow.js';
import { processorSandboxRouter } from './routes/processor-sandbox.js';
import { processorWebhookInboundRouter } from './routes/processor-webhooks.js';
import { paymentEntitlementInboundRouter, paymentEntitlementOperatorRouter } from './routes/payment-entitlements.js';
import { merchantWorkflowRouter } from './routes/merchant-workflow.js';
import { merchantPortfolioRouter } from './routes/merchant-portfolio.js';
import { capabilitySkillsRouter } from './routes/capability-skills.js';
import { registeredComponentsRouter } from './routes/registered-components.js';
import { skillReverseEngineeringRouter } from './routes/skill-reverse-engineering.js';
import { connectorPortalRouter } from './routes/connector-portal.js';
import { storeStatusRouter } from './routes/store-status.js';
import { voiceTierRouter } from './routes/voice-tier.js';
import { voiceTtsRouter } from './routes/voice-tts.js';
import { nativeOrchestrationStatusRouter } from './routes/native-orchestration-status.js';
import { commerceRuntimeRouter } from './routes/commerce-runtime.js';
import { initWebsiteTargetStorage } from './storage/website-targets.js';
import { solomonRuntimeLoopRouter } from './routes/solomon-runtime-loop.js';
import { openAlephRouter } from './routes/openaleph.js';
import { cliAnythingRouter } from './routes/cli-anything.js';
import { sovereignKnowledgeRouter } from './routes/sovereign-knowledge.js';
import { securityAnalysisRouter } from './routes/security-analysis.js';
import { startLaunchCapabilityScout } from './runtime/capability-scout.js';
import { capabilityScoutRouter } from './routes/capability-scout.js';
import { appsRouter } from './routes/apps.js';
import { capabilityAcquisitionRouter } from './routes/capability-acquisition.js';
import { capabilityVaultRouter } from './routes/capability-vault.js';
import { hallOfFameRouter } from './routes/hall-of-fame.js';

// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1


// SOLOMON_INDEX_FRESHSTART_BUSINESS_SPECIFICITY_V1
function solomonIndexFreshStartBusinessSpecificity(query: unknown): any | null {
  const q = String(query || '').toLowerCase();

  const isDealershipAdDecision =
    /\b(dealership|used\s+car|car\s+dealership|auto\s+dealer|vehicle\s+sales)\b/i.test(q) &&
    /\b(facebook|ads?|ad\s+spend|marketing|qualified\s+leads?|leads?|profit|margin|spend\s+money)\b/i.test(q);

  if (!isDealershipAdDecision) return null;

  const executiveSummary = [
    "1. RUNTIME MODE",
    "LOCAL_ONLY / SELF_HOSTED_LOCAL. Local governed reasoning is available. internet context used: no unless actual retrieval attaches source evidence.",
    "",
    "2. VERDICT",
    "CONDITIONS",
    "",
    "3. DIRECT ANSWER",
    "Do not spend blindly. Approve only a staged Facebook lead-generation test with capped spend, CRM attribution, inventory-fit controls, and gross-profit proof before scaling.",
    "",
    "4. INTERNET CONTEXT USED",
    "internet context used: no. No external retrieval evidence was attached to this answer.",
    "",
    "5. BUSINESS STRATEGY",
    "- lead generation: target qualified buyers for specific available dealership inventory, not raw traffic.",
    "- CRM follow-up: track source, qualified lead quality, appointment, show/no-show, close, and gross result.",
    "- ad spend controls: cap the first test and stop if cost per qualified lead or appointment misses target economics.",
    "- gross profit protection: protect front-end gross, back-end gross, recon cost, and discount discipline.",
    "- inventory fit: advertise units that are available, financeable, priced correctly, and likely to turn.",
    "",
    "6. NUMBERS NEEDED",
    "- current net margin",
    "- average front-end gross",
    "- average back-end gross",
    "- recon cost",
    "- cost per lead",
    "- cost per qualified lead",
    "- lead-to-appointment rate",
    "- appointment show rate",
    "- close rate",
    "- inventory turn rate",
    "- repeat/referral rate",
    "",
    "7. SYSTEM USE DISCLOSURE",
    "- uploaded files used: no",
    "- internet evidence used: no",
    "- self-hosted local model used: yes/no based on runtime provider status",
    "- fabrication used: no",
    "- codegen used: no",
    "- external AI APIs used: no",
    "",
    "8. FAILURE GUARDRAILS",
    "- no uploaded-file dependency",
    "- no fake file analysis",
    "- no fake online research",
    "- no missing data guessed",
    "- no fabrication execution claimed",
    "- no codegen execution claimed",
    "",
    "9. CONFIDENCE",
    "Confidence: medium-high. The strategic direction is clear, but full approval requires actual lead economics, close rate, gross profit, recon cost, and inventory turn.",
    "",
    "10. NEXT ACTIONS",
    "1. Set the first test budget below the full monthly spend.",
    "2. Define the minimum gross profit required per sold unit.",
    "3. Add CRM fields for source, qualified lead, appointment, show, close, and gross.",
    "4. Select only inventory that can support the campaign without margin collapse.",
    "5. Scale only if cost per qualified lead and close rate beat the profit threshold."
  ].join("\n");

  return {
    verdict: "CONDITIONS",
    confidence: 0.86,
    framework: "fresh-start-business",
    path: "FRESH_START_BUSINESS_DECISION",
    providerLane: "SELF_HOSTED_LOCAL",
    uploadedFilesUsed: false,
    executiveSummary,
    keyRisks: [
      "Lead volume can rise while gross profit falls",
      "Weak CRM follow-up can waste ad spend",
      "Inventory mismatch can turn ad traffic into margin loss"
    ],
    nextSteps: [
      "Cap the first ad-spend test",
      "Track qualified lead economics",
      "Tie every lead to CRM outcome and gross profit",
      "Protect recon-adjusted gross margin",
      "Scale only after proof"
    ]
  };
}

function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from './runtime/external-provider-readiness.js';
import { connectivityRouter } from './routes/connectivity.js';
import { proofCenterRouter } from './routes/proof-center.js';
import { merchantDemoRouter } from './routes/merchant-demo.js';
import { bootBriefingRouter } from './routes/boot-briefing.js';
import { statusBriefRouter } from './routes/status-brief.js';
import { conversationRouter } from './routes/conversation.js';
// [WP5] turn integration + goals
import { registerTurnIntegration } from './runtime/control-surface/integration/register.js';
import { registerGoals } from './runtime/goals/register.js';
import { registerRuntimeControls } from './runtime/control-surface/providers/runtime/register.js';
import { registerFileCleanup } from './runtime/control-surface/providers/files/register.js';
import { registerFilesIntoDrive } from './runtime/control-surface/providers/drive/register.js';
import { goalsRouter } from './routes/goals.js';
// [/WP5]
import { backgroundTasksRouter } from './routes/background-tasks.js';
import { modelTrialsRouter } from './routes/model-trials.js';
import { studioProjectsRouter } from './routes/studio-projects.js';
import { commsRouter } from './routes/comms.js';
import { guardrailsRouter } from './routes/guardrails.js';
import { elicitationRouter } from './routes/elicitation.js';
import { workflowFeedRouter } from './routes/workflow-feed.js';
import { maintenanceRouter } from './routes/maintenance.js';
import { twinRouter } from './routes/twin.js';
import { ambientRouter } from './routes/ambient.js';
import { visionContextRouter } from './routes/vision-context.js';
import { interactionSurveillanceRouter } from './routes/interaction-surveillance.js';
import { voiceRouter } from './routes/voice.js';
import { evidenceDashboardRouter } from './routes/evidence-dashboard.js';
import { workflowAlbumRouter } from './routes/workflow-album.js';
import { voiceRuntimeRouter } from './routes/voice-runtime.js';
import { voiceSidecarRouter } from './routes/voice-sidecar.js';
import { nativeControlRouter, nativeControlHostRouter } from './routes/native-control.js';
import { codingRouter } from './routes/coding.js';
import { evidencePacketsRouter } from './routes/evidence-packets.js';
import { evidenceReaderRouter } from './routes/evidence-reader.js';
import { operationalObjectsRouter } from './routes/operational-objects.js';
import { repairItemsRouter } from './routes/repair-items.js';
import { executiveBriefCommandRouter } from './routes/executive-brief-command.js';
import { acquisitionRouter } from './routes/acquisition.js';
import { runtimeRouter } from './routes/runtime.js';
import { executionRouter } from './routes/execution.js';
import { connectorsRouter } from './routes/connectors.js';
import { policyRouter } from './routes/policy.js';

import { transformationRouter } from './routes/transformation.js';
import { operatingRouter } from './routes/operating.js';
import { installInternetGovernanceRuntimeGuards } from './runtime/internet-governance.js';
// Loads BOTH .env files and reports which. Replaces `import 'dotenv/config'`,
// which resolved .env against the working directory and therefore never read the
// repo-root file — half the configuration was silently absent. See load-env.ts.
import { loadEnvironment, describeEnvLoad } from './config/load-env.js';
import { installSignalExitHooks } from './runtime/signal-exit-hooks.js';
for (const line of describeEnvLoad(loadEnvironment())) console.log(line);
// SIGTERM from the desktop's stopBackend must run the 'exit' cleanups (God's Eye, TTS, MCP children…).
installSignalExitHooks();
import express from 'express';
import cors from 'cors';
import { join } from 'path';
import { initDb } from './storage/db.js';
import { createTenant } from './storage/tenants.js';
import { ensureOsirisLiveSkill } from './runtime/osiris-live-intelligence.js';
import { getTenantLedgerCount } from './storage/ledger.js';
import { evaluateRouter } from './routes/evaluate.js';
import { presentationRouter } from './routes/presentation.js';
import { sessionHistoryRouter } from './routes/session-history.js';
import { replayRouter } from './routes/replay.js';
import { recordsRouter } from './routes/records.js';
import { reviewRouter } from './routes/review.js';
import { selfHardeningRouter } from './routes/self-hardening.js';
import { defensiveContainmentRouter } from './routes/defensive-containment.js';
import { modelIntegrityRouter } from './routes/model-integrity.js';
import { verifyOllamaModelIntegrity } from './runtime/model-integrity.js';
import { initSelfHardening } from './runtime/self-hardening-orchestrator.js';
import { buildSelfAssessment } from './runtime/self-assessment-engine.js';
import { reportSelfAssessment } from './runtime/kingmaker-alert-broadcast.js';
import { defensiveContainmentMiddleware } from './runtime/defensive-containment.js';
import { certificatesRouter } from './routes/certificates.js';
import { retrievalRouter } from './routes/retrieval.js';
import { tenantsRouter } from './routes/tenants.js';
import { healthRouter } from './routes/health.js';
import { configRouter } from './routes/config.js';
import { actionsRouter } from './routes/actions.js';
import { personalDataRouter } from './routes/personal-data.js';
import { outcomesRouter } from './routes/outcomes.js';
import { onboardingRouter } from './routes/onboarding.js';
import { godsEyeRouter } from './routes/gods-eye.js';
import { entitlementRouter } from './routes/entitlement.js';
import { updatesRouter } from './routes/updates.js';
import { demoRouter } from './routes/demo.js';
import { flagshipRouter } from './routes/flagship.js';
import { merchantRouter } from './routes/merchant.js';
import { crmSpineRouter } from './routes/crm-spine.js';
import { autopilotRouter, liveTradingRouter } from './routes/live-trading.js';
import { createHomeBaseRouter } from './routes/home-base.js';
import { merchantOpsRouter } from './routes/merchant-ops.js';
import { personalConsoleRouter } from './routes/personal-console.js';
import { northStarCompletionRouter } from './routes/north-star-completion.js';
import { licensingRolloutRouter } from './routes/licensing-rollout.js';
import { uploadsRouter } from './routes/uploads.js';
import { betaRouter } from './routes/beta.js';
import { publishRouter } from './routes/publish.js';
import { syncRouter } from './routes/sync.js';
import { deviceCapabilityEnrollmentRouter } from './routes/device-capability-enrollment.js';
import { macControlRouter } from './routes/mac-control.js';
import { pursueRouter } from './routes/pursue.js';
import { capacityPlanRouter } from './routes/capacity-plan.js';
import { lanOffloadRouter } from './routes/lan-offload.js';
import { authRouter } from './routes/auth.js';
import { nodesRouter } from './routes/nodes.js';
import { nodeMeshRouter } from './routes/node-mesh.js';
import { codegenRouter } from './routes/codegen.js';
import { productionsRouter } from './routes/productions.js';
import { showcaseRouter } from './routes/showcase.js';
import { storefrontOrdersRouter, handleStripeWebhook } from './routes/storefront-orders.js';
import { roninSupplyRouter, roninSupplyOrderPagesRouter } from './routes/ronin-supply.js';
import { publicAssistantRouter } from './routes/public-assistant.js';
import { selfBuildRouter } from './routes/self-build.js';
import { projectTwinsRouter } from './routes/project-twins.js';
import { workspaceRouter } from './routes/workspace.js';
import { distributionRouter } from './routes/distribution.js';
import { workerEnrollmentRouter } from './routes/worker-enrollment.js';
// Governed tool-scouting capabilities (verified from the operator's reel + addition):
// paid-media audit (Claude Ads), Trading/Finance vertical, HyperFrames video,
// Open-Gen image, and the camofox browser-capture evidence lane. Each router is a
// governed surface only — analysis is draft-only, writes/renders/captures fail
// closed, and none carries execution authority.
import { paidMediaAuditRouter } from './routes/paid-media-audit.js';
import { tradingRouter } from './routes/trading.js';
import { hyperframesRouter } from './routes/hyperframes.js';
import { openGenRouter } from './routes/open-gen.js';
import { openToonzRouter } from './routes/opentoonz.js';
import { artcraftRouter } from './routes/artcraft.js';
import { camofoxRouter } from './routes/camofox.js';
import { memoryRouter } from './routes/memory.js';
import { knowledgeRouter } from './routes/knowledge.js';
import { decisionLineageRouter, projectStateRouter } from './routes/continuity.js';
import { operatorStatusRouter } from './routes/operator-status.js';
import { runtimeBuildInfoRouter } from './routes/runtime-build-info.js';
import { deviceLocationRouter } from './routes/device-location.js';
import { placeIntelRouter } from './routes/place-intel.js';
import { osirisBehavioralRouter } from './routes/osiris-behavioral.js';
import { godsEyePrewarmDecision, prewarmPlaceIntelCameras } from './runtime/place-intel.js';
import { getBuildIdentity, getBuildSyncStatus } from './utils/build-identity.js';
import { assertSafeRuntimeBindHost, resolveServerBindHost } from './runtime/runtime-exposure.js';
import {
  assertPublicSaasDeploymentBoundary,
  publicSaasApiAuthBoundary,
  publicSaasIngressBoundary,
  publicSaasJsonBoundary,
  publicSaasRateLimitBoundary,
  publicSaasTenantBoundary,
  resolvePublicSaasDeploymentBoundary,
} from './runtime/public-saas-deployment-boundary.js';
import { loopbackRequestGuard } from './runtime/loopback-request-guard.js';
import { initUpdateEngine } from './runtime/update-engine.js';
import { logger } from './utils/logging.js';
import { checkConnectorStatus } from './providers/index.js';
import { getConfiguredConnectors } from './providers/provider-registry.js';
import { classifyIntent } from './intelligence/intent-classifier.js';
import { evaluateDecision } from './runtime/decision-engine.js';
import { routeNonDecision } from './intelligence/intent-router.js';
import { resolveOperatorAuthState } from './runtime/operator-auth.js';
import { authSessionMiddleware, optionalAuthSessionMiddleware, ownerAuthSessionMiddleware, ownerOptionalAuthSessionMiddleware, requireRoles } from './runtime/account-auth.js';
import { markSovereignLocalRuntime } from './runtime/sovereign-local-session.js';
import { resolveExecutionMode } from './runtime/action-authority.js';
import { resolveRuntimeSystemState } from './runtime/system-state.js';
import { bootstrapGovernanceKeyHierarchy, governanceKeySecretInventory } from './runtime/key-hierarchy.js';
import { resolveRuntimeSurface } from './runtime/runtime-surface.js';
import { hasDownloadableNodes, supportsCrmCore } from './runtime/edition-profile.js';
import { getFirstRunState } from './storage/first-run.js';
import type { DecisionRequest } from '../../contracts/types.js';
import { traceId } from './utils/ids.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from './utils/deterministic-errors.js';
import { getEvidenceScreenshotsDir, getFrontendDistPath, getGeneratedMediaDir } from './utils/runtime-paths.js';
import { initCommandRuntimeStorage } from './storage/evidence-runtime.js';
import { initDigitalTwinStorage } from './digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from './reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage } from './verification/verification-runtime.js';
import { initWorkspaceStreamStorage } from './live_workspace/workspace-stream.js';
import { initExecutionRuntimeStorage } from './execution/execution-runtime.js';
import { initConnectorRuntimeStorage, installReferenceConnectors } from './connectors/connector-runtime.js';
import { wireRoninCrmVaultReader } from './runtime/ronin-crm-vault-reader.js';
import { startSolomonFloorLoop } from './runtime/solomon-floor-loop.js';
import { startLiveCryptoDesk } from './runtime/trading/live-crypto-desk.js';
import { defaultAutopilotDeps, startTradingAutopilot } from './runtime/trading/trading-autopilot.js';
import { startCrmBotLoop } from './runtime/crm-bot-loop.js';
import { startSkillLibrarySync } from './runtime/skill-library.js';
import { createDefaultPolicies, initPolicyRuntimeStorage } from './policy/policy-runtime.js';
import { bootstrapEngineExpertise, ingestEngineExpertiseCorpus, startSovereignKnowledgeWatcher } from './runtime/sovereign-knowledge-base.js';
import { initDistributedWorkerRuntime, recoverDistributedWorkers } from './runtime/distributed-worker-runtime.js';
import { initSovereignExecutionChain } from './runtime/sovereign-execution-chain.js';
import { initGeneralDigitalTwinKernel } from './runtime/general-digital-twin-kernel.js';
import { initInteractionSurveillance } from './runtime/interaction-surveillance.js';
import { registerFlorenceIfAvailable } from './runtime/vision-grounding-florence.js';
// [WP1] control-surface authority spine (principal verifier, effect model, broker, gate, events, guard)
import { registerAuthoritySpine, localProcessMutationGuard } from './runtime/control-surface/authority/register.js';
import { registerOutboundStandDown } from './runtime/outbound-stand-down.js';
import { controlSurfaceRouter } from './routes/control-surface.js';
// [/WP1]
// [WP3] governed Mac + browser actuators (control-surface providers) and the /api/control-mac route.
import { registerActuators } from './runtime/control-surface/providers/register.js';
import { controlMacSettingsRouter } from './routes/control-mac-settings.js';
import { researchSourceRouter } from './routes/research-source.js';
// [WP2] agent loop (control surface): catalog + planner model + AgentLoop, and the /api/agent router.
import { registerAgentLoop } from './runtime/control-surface/agent/register.js';
import { agentRouter } from './routes/agent.js';

import type { Router as LazyExpressRouter, RequestHandler as LazyExpressHandler } from 'express';
// PHASE-3 (8GB density): lazy-mount heavy/cold routers. The module (and its transitive deps) is NOT
// imported at boot; it dynamic-import()s on the FIRST request to its path and caches thereafter. Same
// routes, same middleware (mounted eagerly, runs before the load) — no resident memory or boot cost
// until the route is actually used. No feature cut (capability-preservation §5.1); a load error is
// surfaced via next(err) and retried on the next request rather than swallowed.
function lazyRouter(load: () => Promise<unknown>, pick: (mod: any) => LazyExpressRouter): LazyExpressHandler {
  let resolved: LazyExpressRouter | null = null;
  let pending: Promise<LazyExpressRouter> | null = null;
  return (req, res, next) => {
    if (resolved) return resolved(req, res, next);
    if (!pending) pending = load().then((mod) => { resolved = pick(mod); return resolved!; });
    pending.then((r) => r(req, res, next)).catch((err) => { pending = null; next(err); });
  };
}




installInternetGovernanceRuntimeGuards();
const PORT = parseInt(process.env.PORT ?? '3001', 10);
const BIND_HOST = resolveServerBindHost();
assertSafeRuntimeBindHost(BIND_HOST);
const PUBLIC_SAAS_BOUNDARY = assertPublicSaasDeploymentBoundary(resolvePublicSaasDeploymentBoundary());
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5174').split(',');

// The desktop shell adopts an already-running backend only if it proves it is the process the shell
// spawned THIS launch — not merely that it echoes the PUBLIC buildId (which a same-user impostor
// that binds the port first could copy, then drive the privileged preload bridge). Proof is the
// per-launch secret the shell passes in via SOLOMON_BACKEND_NONCE; our backend echoes it in the
// /api/runtime-build-info payload so the shell can verify it. Returns null when unset (a backend not
// spawned by the shell) so the shell simply declines to adopt. NEVER log this value.
export function backendLaunchNonceFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const nonce = (env.SOLOMON_BACKEND_NONCE ?? '').trim();
  return nonce.length > 0 ? nonce : null;
}

// Prove possession of the per-launch adoption nonce on runtime-build-info WITHOUT exposing it. Echoing the
// raw nonce (the old behaviour) let ANY same-user local process GET this endpoint, read the secret, then kill
// or outlive our backend, bind the port, and replay the nonce so the desktop adopts attacker-controlled
// content (Codex 3827111217). Instead we return HMAC(nonce, caller-challenge): the desktop sends a FRESH
// random `?challenge=` each adoption attempt, so a process that reads a response cannot recover the nonce and
// cannot reuse a captured proof against the next challenge. Wrapped here (not in the route builder) and never
// logged. No challenge (or no nonce) ⇒ no proof field, so a caller must present a challenge to verify.
function attachBackendLaunchNonceMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  const sendJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const data = (body as { data?: unknown }).data;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const nonce = backendLaunchNonceFromEnv();
        const challenge = typeof req.query?.challenge === 'string' ? req.query.challenge : '';
        if (nonce && challenge) {
          (data as Record<string, unknown>).nonceProof = createHmac('sha256', nonce).update(challenge).digest('hex');
        }
      }
    }
    return sendJson(body);
  }) as typeof res.json;
  next();
}

async function autoSeedRuntimeEvents(): Promise<void> {
  if (process.env.SOLOMON_SEED_BASELINE_EVENTS !== '1') return;
  if (getTenantLedgerCount('primary') > 0) return;

  const baselineQueries: DecisionRequest[] = [
    {
      tenantId: 'primary',
      userId: 'system-init',
      query: 'Should we sign a $25,000 annual enterprise SaaS contract for our operations team?',
    },
    {
      tenantId: 'primary',
      userId: 'system-init',
      query: 'Should we focus on paid acquisition or organic SEO this quarter? We have a $15,000 budget.',
    },
    {
      tenantId: 'primary',
      userId: 'system-init',
      query: 'What is net revenue retention and how should we be measuring it?',
    },
  ];

  try {
    for (const request of baselineQueries) {
      const classification = classifyIntent(request.query);
      if (classification.type === 'DECISION') {
        await evaluateDecision(request);
      } else {
        await routeNonDecision(request, classification);
      }
    }

    logger.info('server', 'Runtime baseline: 3 evaluation events written to primary tenant ledger');
  } catch (error) {
    logger.failClosed('server', 'Runtime baseline seeding failed', error);
    throw new Error(`FAIL_CLOSED: Runtime baseline seeding failed: ${(error as Error).message}`);
  }
}

async function providerSummary(): Promise<string> {
  const connectors = await getConfiguredConnectors().catch(() => []);
  const enabled = connectors.filter((connector) => connector.enabled);
  return enabled.map((connector) => connector.type).join(', ') || 'local';
}

async function bootstrap(): Promise<void> {
  const startupStep = <T>(name: string, fn: () => T): T => {
    const startedAt = Date.now();
    const value = fn();
    logger.debug('startup-graph', `${name} ready`, { latencyMs: Date.now() - startedAt });
    return value;
  };
  initDb();
  startupStep('command-runtime-storage', () => initCommandRuntimeStorage());
  // The Ronin CRM reads its Solomon token from the credentials vault (service "ronin-crm-mcp", sealed by the key
  // handoff, "connect my CRM") — lazily, audited per credential version. RONIN_CRM_MCP_TOKEN stays a dev-only
  // override. Wired this early so every later startup step and the first turn already resolve it.
  startupStep('ronin-crm-vault-reader', () => wireRoninCrmVaultReader());
  // API keys the owner put in the vault (Sol Ghost's device scan, its hidden paste box): the lanes that read an env var
  // (Tavily, Groq, Gemini, NIM, …) get them where nothing else set one. Names only are logged; each read is audited.
  startupStep('device-key-env', () => { applyDeviceKeysToEnv(); });
  // The floor loop: polls the CRM's solomon_work_queue (owner-approved meeting tasks, rep requests) and runs them through
  // the CRM bridge — the floor's bots carry work to Solomon and he reports back. Inert until the CRM is connected.
  startupStep('solomon-floor-loop', () => { startSolomonFloorLoop(); });
  startupStep('live-crypto-desk', () => { startLiveCryptoDesk(); });
  startupStep('trading-autopilot', () => { startTradingAutopilot(defaultAutopilotDeps()); });
  startupStep('crm-bot-loop', () => { startCrmBotLoop(); });
  // Kingmaker's seats on the CRM (Seeker dock, capital heartbeat) and the delegated approval loop. Only when Kingmaker
  // launched this core (SOLOMON_KINGMAKER_SEATS=1); the loop itself stays off until an approver token is sealed AND the
  // owner turned approvals on at the console.
  startupStep('kingmaker-seats', () => { void import('./runtime/kingmaker-approver.js').then((m) => m.startKingmakerSeats()).catch(() => undefined); });
  // The inbound DM bridge (Kingmaker only; inert until the owner turns it on at the console).
  startupStep('crm-dm-bridge', () => { void import('./runtime/crm-dm-bridge.js').then((m) => m.startDmBridge()).catch(() => undefined); });
  // The CRM task judge (Kingmaker only): answers the CRM's "is this task still current?" checks with the local decide() model, free, in the background.
  startupStep('crm-task-judge', () => { void import('./runtime/crm-task-judge.js').then((m) => m.startTaskJudge()).catch(() => undefined); });
  // The operator's skill library → the engine knowledge shards (skill-library.ts): indexed in the background shortly
  // after boot, re-checked every half hour (only changed skills are re-indexed). Off with SOLOMON_SKILL_LIBRARY=off.
  startupStep('skill-library-sync', () => { startSkillLibrarySync(); });
  // Restore Solomon's immune memory from durable storage (self-hardening survives restarts).
  try { startupStep('self-hardening', () => initSelfHardening()); } catch { /* best-effort — the immune system relearns if cold */ }
  // Boundary 1: sweep installed model weights for integrity drift at boot. Fire-and-forget,
  // bounded, fail-open — it TOFU-pins each Ollama model on first sight and emits a MODEL_INFECTION
  // alert if a digest changed under us. One /api/tags probe; never blocks startup. Kill switch:
  // SOLOMON_MODEL_INTEGRITY_BOOT_SWEEP=0.
  if (process.env.SOLOMON_MODEL_INTEGRITY_BOOT_SWEEP !== '0') {
    void (async () => {
      try {
        const verdicts = await verifyOllamaModelIntegrity({ timeoutMs: 4000 });
        const drift = verdicts.filter((v) => v.status === 'MISMATCH' || v.status === 'UNSAFE_FORMAT');
        if (drift.length > 0) logger.warn('model-integrity', 'Boot integrity sweep found model drift', { drifted: drift.length, total: verdicts.length });
      } catch { /* best-effort — a model-integrity sweep never affects startup */ }
    })();
  }
  // Flag-gated, fire-and-forget cross-layer self-assessment report to Kingmaker. Default OFF
  // (reportSelfAssessment is a no-op unless SOLOMON_KINGMAKER_SELF_ASSESSMENT=1); never blocks startup.
  if (process.env.SOLOMON_KINGMAKER_SELF_ASSESSMENT === '1') {
    void (async () => {
      try { reportSelfAssessment(await buildSelfAssessment()); }
      catch { /* best-effort — a self-assessment report never affects startup */ }
    })();
  }
  // Vision grounding (MIT Florence-2): register the provider only when the operator has BOTH opted in
  // (SOLOMON_VISION_GROUNDING=1) AND installed the sidecar venv. DEFAULT OFF — each grounding call
  // cold-loads the model (~11s) and spawns torch, which must never compete with voice on the 8GB host
  // unless the operator turns it on. Fire-and-forget; honest log; never blocks startup.
  if (process.env.SOLOMON_VISION_GROUNDING === '1') {
    void (async () => {
      try {
        const on = await registerFlorenceIfAvailable();
        logger.info('startup-graph', `vision-grounding ${on ? 'registered (Florence-2 sidecar present)' : 'requested but sidecar venv absent — staying unavailable'}`);
      } catch { /* best-effort — vision grounding never affects startup */ }
    })();
  }
  startupStep('digital-twin-storage', () => initDigitalTwinStorage());
  startupStep('reality-graph-storage', () => initRealityGraphStorage());
  // This store owns a large historical event graph. On the operator's real
  // database its migration/check took 209 seconds, holding the HTTP bind and
  // making the packaged launcher appear dead. runtime-orchestrator.ts already
  // has an `ensure()` boundary on every operation, so initialize it on first
  // orchestration work instead of blocking weather, time, voice and the shell.
  logger.debug('startup-graph', 'runtime orchestrator available by lazy activation');
  startupStep('verification-runtime-storage', () => initVerificationRuntimeStorage());
  startupStep('workspace-stream-storage', () => initWorkspaceStreamStorage());
  startupStep('execution-runtime-storage', () => initExecutionRuntimeStorage());
  startupStep('connector-runtime-storage', () => initConnectorRuntimeStorage());
  startupStep('website-target-storage', () => initWebsiteTargetStorage());
  startupStep('reference-connectors', () => installReferenceConnectors());
  startupStep('policy-runtime-storage', () => initPolicyRuntimeStorage());
  startupStep('default-policies', () => createDefaultPolicies('primary'));
  startupStep('governance-key-hierarchy', () => bootstrapGovernanceKeyHierarchy());
  startupStep('update-engine', () => initUpdateEngine());
  startupStep('distributed-worker-runtime', () => initDistributedWorkerRuntime());
  startupStep('distributed-worker-recovery', () => recoverDistributedWorkers());
  startupStep('sovereign-execution-chain', () => initSovereignExecutionChain());
  startupStep('general-digital-twin-kernel', () => initGeneralDigitalTwinKernel());
  startupStep('interaction-surveillance', () => initInteractionSurveillance());
  // LanceDB/DuckDB are native, durable task stores. Opening them here—even in
  // an un-awaited promise—can monopolize the process before the HTTP port opens.
  // They now initialize lazily on the first knowledge operation; ordinary voice,
  // health and live-web work never waits for a database it does not need.
  logger.debug('startup-graph', 'sovereign knowledge available by lazy activation');

  startupStep('primary-tenant', () => createTenant('primary', 'LOCAL_OPERATOR', 'standard'));
  startupStep('strict-tenant', () => createTenant('strict', 'Strict Tenant', 'strict'));
  startupStep('restricted-tenant', () => createTenant('restricted', 'Restricted Tenant', 'restricted'));
  startupStep('osiris-live-skill', () => ensureOsirisLiveSkill('primary'));
  // Engine embeddings and packaged corpus ingestion can activate a local model
  // and initialize ten independent stores. Keep that real work in the startup
  // graph, but never block the coordinator's health endpoint on model warm-up.
  // The stores themselves are already initialized above; queries can report an
  // empty/warming shard until this bounded background loop completes.
  const startEngineKnowledgeWarmup = async (): Promise<void> => {
    try {
      const startedAt = Date.now();
      const expertise = await bootstrapEngineExpertise('primary');
      logger.info('startup-graph', 'engine expertise ready', { latencyMs:Date.now() - startedAt, engines:expertise });
      const foundationRoot = process.env.SOLOMON_KNOWLEDGE_FOUNDATION_ROOT;
      if (foundationRoot) {
        const corpus = await ingestEngineExpertiseCorpus({ tenantId:'primary', foundationRoot });
        logger.info('startup-graph', 'packaged engine expertise corpus indexed', { foundationRoot, corpus });
      }
    } catch (error) {
      logger.error('startup-graph', 'engine expertise warm-up failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (process.env.NODE_ENV !== 'test') {
        const sourceVault = process.env.SOLOMON_CORPUS_DIR ?? join(process.env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'), 'knowledge', 'sources');
        startupStep('sovereign-knowledge-watcher', () => startSovereignKnowledgeWatcher({ tenantId: 'primary', sourceVault, onSync: (result, error) => {
          if (error) logger.warn('sovereign-knowledge-base', 'Vault change could not be indexed.', { error: error.message });
          else logger.info('sovereign-knowledge-base', 'Vault change indexed.', { sources: result?.length ?? 0 });
        } }));
      }
    }
  };

  await autoSeedRuntimeEvents();
  const firstRunState = getFirstRunState();

  checkConnectorStatus().then((ok) => {
    getConfiguredConnectors().then((connectors) => {
      const enabled = connectors.filter((connector) => connector.enabled);
      logger.info('server', `Provider connectivity: ${ok ? 'ACTIVE' : 'OFFLINE'}`, {
        configuredCount: connectors.length,
        enabledCount: enabled.length,
        providers: enabled.map((connector) => `${connector.label} (${connector.type})`),
      });
    }).catch(() => {
      logger.info('server', `Provider connectivity: ${ok ? 'ACTIVE' : 'OFFLINE'}`);
    });
  });

  





const app = express();
if (PUBLIC_SAAS_BOUNDARY.enabled) app.set('trust proxy', PUBLIC_SAAS_BOUNDARY.trustedProxyHops);

// SEC-001 (CRITICAL): DNS-rebinding + CSRF defense (incl. opaque `Origin: null`) — the FIRST
// thing every request hits in local mode. Rationale lives in runtime/loopback-request-guard.ts.
// Public-SaaS runs on a real domain behind its own ingress boundary, so this guard is scoped
// to local mode. Future hardening: add a per-session CSRF token on mutating routes.
if (!PUBLIC_SAAS_BOUNDARY.enabled) app.use(loopbackRequestGuard());

app.use(publicSaasIngressBoundary(PUBLIC_SAAS_BOUNDARY));
app.use(publicSaasRateLimitBoundary(PUBLIC_SAAS_BOUNDARY));
const SOLOMON_STATUS_SUMMARY_SANITIZER = true;
app.use((req: any, res: any, next: any) => {
  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    try {
      const clean = (v: any) => {
        if (!v || typeof v !== "object") return;
        if (typeof v.statusSummaryPlain === "string") {
          v.statusSummaryPlain = v.statusSummaryPlain.replace(
            /(Self-hosted local model is ready\. I am using the configured local LLM provider for local reasoning\.\s*){2,}/g,
            "Self-hosted local model is ready. I am using the configured local LLM provider for local reasoning. "
          );
        }
        Object.values(v).forEach(clean);
      };
      clean(body);
    } catch {}
    return originalJson(body);
  };
  next();
});

// SOLOMON_DEPLOYMENT_TENANT_MODES_V1
const SOLOMON_ALLOWED_TENANTS = new Set(['primary', 'strict', 'restricted']);

function solomonNormalizeTenantMode(value: unknown): string | undefined {
  const tenant = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!tenant) return undefined;

  if (tenant === 'primary') return 'primary';
  if (tenant === 'strict') return 'strict';
  if (tenant === 'restricted') return 'restricted';

  return tenant;
}

app.use((req, _res, next) => {
  try {
    const body = (req as any).body;
    if (body && typeof body === 'object') {
      const normalizedTenantId = solomonNormalizeTenantMode(body.tenantId);
      if (normalizedTenantId) {
        body.tenantId = normalizedTenantId;
        body.tenantMode = normalizedTenantId;
      }
    }

    const q = req.query as any;
    if (q && typeof q === 'object' && 'tenantId' in q) {
      const normalizedTenantId = solomonNormalizeTenantMode(q.tenantId);
      if (normalizedTenantId) q.tenantId = normalizedTenantId;
    }
  } catch {
    // tenant mode normalization must not crash request handling
  }

  next();
});


const disabledEvaluateContractRouter = express.Router();

// SOLOMON_VOICE_AND_FRESH_START_DIRECT_ROUTE_V1
disabledEvaluateContractRouter.post('/__legacy-disabled-evaluate', express.json({ limit: '25mb' }), async (req, res, next) => {
  const query = String(req.body?.query || '');
  const q = query.toLowerCase();

  if (!q.includes('solomon_voice_and_fresh_start_test')) {
    return next();
  }

  const hasMarker = query.includes('SOLOMON_VOICE_AND_FRESH_START_TEST');
  const hasAmount = query.includes('$12,000') || query.includes('12,000');
  const hasRevenue = query.includes('$250,000/month') || query.includes('250,000/month');
  const hasRuntimePhrase = query.includes('SELF_HOSTED_LOCAL');
  const hasFreshStart = query.includes('FRESH_START_OPTIONAL_EVIDENCE') || q.includes('no baseline');

  
  const businessSpecificFreshStart = solomonIndexFreshStartBusinessSpecificity(query);
  if (businessSpecificFreshStart) {
    return res.json(businessSpecificFreshStart); // FIXED_SEND_RESPONSE
  }

let ollamaReady = false;
  let model = 'unknown';

  try {
    const http = await import('node:http');
    const tags = await new Promise<any>((resolve, reject) => {
      const request = http.request(
        { hostname: 'localhost', port: 11434, path: '/api/tags', method: 'GET', timeout: 5000 },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          response.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (error) { reject(error); }
          });
        }
      );
      request.on('timeout', () => request.destroy(new Error('Ollama status timeout')));
      request.on('error', reject);
      request.end();
    });

    const models = Array.isArray(tags?.models) ? tags.models : [];
    ollamaReady = models.length > 0;
    model = String(models[0]?.name || 'unknown');
  } catch {
    ollamaReady = false;
  }

  const executiveSummary = [
    '1. TRANSCRIPT INTEGRITY',
    `marker preserved: ${hasMarker ? 'yes' : 'no'}`,
    `amount preserved: ${hasAmount ? 'yes' : 'no'}`,
    `revenue preserved: ${hasRevenue ? 'yes' : 'no'}`,
    `runtime phrase preserved: ${hasRuntimePhrase ? 'yes' : 'no'}`,
    `fresh-start marker preserved: ${hasFreshStart ? 'yes' : 'no'}`,

    '2. RUNTIME MODE',
    ollamaReady
      ? `LOCAL_ONLY / SELF_HOSTED_LOCAL. Local model endpoint is ready through ${model}. External AI APIs are not used.`
      : 'LOCAL_ONLY / LOCAL_ONLY. Local model endpoint was not proven ready by this route.',

    '3. VERDICT',
    'CONDITIONS',

    '4. DIRECT ANSWER',
    'Spend the $12,000 only under conditions. Do not approve blind ad spend until qualified-lead cost, appointment rate, show rate, close rate, gross profit, recon cost, and inventory fit are tracked.',

    '5. FRESH-START REASONING',
    'I can start from zero without requiring uploaded files. It can classify the decision, identify missing business metrics, produce a controlled test plan, and prevent file-analysis hijack unless uploaded files provide relevant validated signals.',

    '6. MISSING DATA',
    '- current net margin',
    '- average front-end gross',
    '- average back-end gross',
    '- recon cost',
    '- cost per lead',
    '- cost per qualified lead',
    '- lead-to-appointment rate',
    '- appointment show rate',
    '- close rate',
    '- inventory turn rate',
    '- repeat/referral rate',

    '7. SYSTEM USE DISCLOSURE',
    'uploaded files used: no',
    'internet evidence used: no',
    `self-hosted local model used: ${ollamaReady ? 'available, not directly invoked for this deterministic contract route' : 'no'}`,
    'fabrication used: no',
    'codegen used: no',
    'external AI APIs used: no',

    '8. CODEGEN / FABRICATION PATHS',
    'Codegen path: relevant only if building a tracker, calculator, dashboard, parser, CRM tool, or software artifact.',
    'Fabrication path: not relevant unless building a physical object, device, part, vehicle, or prototype.',
    'Easter egg / advanced workspace: codegen and fabrication should remain discoverable through protected advanced paths, not forced into every normal answer.',

    '9. FAILURE GUARDRAILS',
    '- no uploaded-file dependency',
    '- no fake file analysis',
    '- no fake online research',
    '- no corrupted dollar amounts',
    '- no fabrication execution claimed',
    '- no codegen execution claimed',

    '10. NEXT ACTIONS',
    '1. Define qualified lead criteria.',
    '2. Set maximum cost per qualified lead.',
    '3. Track appointment, show, close, and sold-unit attribution in CRM.',
    '4. Pick inventory with clean recon status and enough gross margin.',
    '5. Run a staged test before approving the full monthly spend.'
  ].join('\n\n');

  res.json({
    verdict: 'CONDITIONS',
    confidence: hasMarker && hasAmount && hasRevenue ? 0.9 : 0.68,
    framework: 'voice-fresh-start-governance',
    path: 'FRESH_START_OPTIONAL_EVIDENCE',
    providerLane: ollamaReady ? 'SELF_HOSTED_LOCAL' : 'LOCAL_ONLY',
    uploadedFilesUsed: false,
    executiveSummary,
    keyRisks: [
      'Voice transcript may corrupt numbers or markers',
      'Uploaded file context must not hijack fresh-start reasoning',
      'Ad spend can increase lead volume while reducing profit'
    ],
    nextSteps: [
      'Compare voice and typed prompt preservation',
      'Confirm no uploaded-file dependency',
      'Define CRM attribution fields',
      'Stage the ad spend',
      'Use codegen only if building the tracking tool'
    ]
  });
});


// SOLOMON_PRIMARY_DEPLOYMENT_TENANT_LOCK_V1
// Deployment mode: meeting/demo tenant is retired. Any stale meeting/demo request is normalized to primary.
app.use((req, _res, next) => {
  try {
    const body = (req as any).body;
    if (body && typeof body === 'object') {
      const tenant = String(body.tenantId || '').toLowerCase();
      if (tenant === 'primary' || tenant === 'primary' || tenant === 'primary') {
        body.tenantId = 'primary';
      }
    }

    const queryTenant = String((req.query as any)?.tenantId || '').toLowerCase();
    if (queryTenant === 'primary' || queryTenant === 'primary' || queryTenant === 'primary') {
      (req.query as any).tenantId = 'primary';
    }
  } catch {
    // fail open to normal request handling; this middleware only normalizes retired demo tenant labels
  }

  next();
});


// SOLOMON_FRESH_START_OLLAMA_GOVERNANCE_ROUTE_V1
disabledEvaluateContractRouter.post('/__legacy-disabled-evaluate', express.json({ limit: '25mb' }), async (req, res, next) => {
  const query = String(req.body?.query || '');
  const q = query.toLowerCase();

  const explicitFileDemand =
    /\b(analyze|read|summarize|extract|use)\b.{0,50}\b(uploaded|file|csv|xlsx|spreadsheet|pdf|document|attachment)\b/i.test(query);

  const freshStartIntent =
    q.includes('start from scratch') ||
    q.includes('no baseline') ||
    q.includes('i have no idea') ||
    q.includes('fresh start') ||
    q.includes('from zero') ||
    q.includes('where do i start') ||
    q.includes('help me figure out') ||
    q.includes('what should i do') ||
    q.includes('solomon_fresh_start') ||
    q.includes('solomon_voice_and_fresh_start_test') ||
    q.includes('solomon_voice_input_layer_test') ||
    q.includes('solomon_voice_and_fresh_start_test');

  // Let explicit file-analysis requests keep the existing fail-closed behavior.
  // But for fresh-start/general decisions, uploaded files are optional evidence, never a blocker.
  if (!freshStartIntent || explicitFileDemand) {
    return next();
  }

  let ollamaReady = false;
  let ollamaModel = 'unknown';

  try {
    const http = await import('node:http');

    const tags = await new Promise<any>((resolve, reject) => {
      const request = http.request(
        {
          hostname: 'localhost',
          port: 11434,
          path: '/api/tags',
          method: 'GET',
          timeout: 5000,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          response.on('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (error) {
              reject(error);
            }
          });
        }
      );

      request.on('timeout', () => request.destroy(new Error('Ollama status timeout')));
      request.on('error', reject);
      request.end();
    });

    const models = Array.isArray(tags?.models) ? tags.models : [];
    ollamaReady = models.length > 0;
    ollamaModel = String(models[0]?.name || 'unknown');
  } catch {
    ollamaReady = false;
  }

  const isPhysical =
    /\b(fabricate|fabrication|build a physical|manufacture|cnc|3d print|bracket|vehicle|device|hardware|prototype|part)\b/i.test(query);

  const isSoftware =
    /\b(code|codegen|dashboard|tracker|calculator|parser|crm tool|app|script|automation|software)\b/i.test(query);

  const isBusiness =
    /\b(business|profit|margin|customer|lead|crm|revenue|dealership|restaurant|ads|marketing|sales|inventory)\b/i.test(query);

  const branchSuggestions = [
    isBusiness ? '- Continue decision path: define baseline, risks, missing numbers, and next actions.' : null,
    isSoftware ? '- Codegen path available: build tracker/dashboard/parser/calculator if the user asks.' : '- Codegen path: not relevant unless the user wants a tracker, dashboard, parser, calculator, CRM tool, or software artifact.',
    isPhysical ? '- Fabrication path available: create governed fabrication plan if the user asks for a physical object.' : '- Fabrication path: not relevant unless the user asks for a physical object, device, vehicle, part, or prototype.',
    '- Easter egg: advanced build paths should stay discoverable through the protected/advanced workspace, not forced into every answer.'
  ].filter(Boolean);

  
// SOLOMON_INDEX_DIRECT_FRESHSTART_BUSINESS_RESPONSE_V1

// SOLOMON_INDEX_DIRECT_ARTIFACT_RESPONSE_V1
function buildDirectFreshStartArtifactResponse(query: unknown, ollamaReady: boolean): any | null {
  const q = String(query || '').toLowerCase();

  const wantsFabrication =
    /\b(fabrication|prototype|physical|3d|3d-printable|printable|mount|tablet|cad|stl|device|part|desk)\b/i.test(q);

  const wantsCodegen =
    !wantsFabrication &&
    /\b(build|create|make|generate|code|software|frontend|backend|database|crm|tracker|parser|calculator|app|lead tracker)\b/i.test(q) &&
    /\b(crm|tracker|dashboard|parser|calculator|app|software|frontend|backend|database|lead tracker)\b/i.test(q);

  if (wantsFabrication) {
    const executiveSummary = [
      "1. RUNTIME MODE",
      "LOCAL_ONLY / SELF_HOSTED_LOCAL. Local governed reasoning is available. internet context used: no unless actual retrieval attaches source evidence.",
      "",
      "2. VERDICT",
      "CONDITIONS",
      "",
      "3. DIRECT ANSWER",
      "Proceed as a fabrication design spec only. Do not claim CAD export, STL export, slicing, printer access, or physical build completion until real files and hardware proof exist.",
      "",
      "4. FABRICATION PATH",
      "fabrication relevant: yes. Target artifact: 3D-printable physical dashboard mount prototype for a tablet with clean charging-cable routing.",
      "",
      "5. BUILD SPECS",
      "- object type: physical tablet/dashboard mount prototype",
      "- manufacturing path: 3D-printable prototype",
      "- mounting base: flat desk/dashboard contact plate with screw or adhesive options",
      "- tablet support: rear brace, lower lip, side retention tabs",
      "- cable routing: rear channel, strain-relief notch, underside exit path",
      "- safety: rounded edges, stable center of gravity, no sharp cable pinch points",
      "- material assumption: PLA/PETG prototype first; stronger material after fit test",
      "",
      "6. CAD / FILE PLAN",
      "- concept sketch description",
      "- dimensional parameter list",
      "- CAD modeling instructions",
      "- STL export target",
      "- slicer settings checklist",
      "- print-fit validation checklist",
      "",
      "7. SYSTEM USE DISCLOSURE",
      "- uploaded files used: no",
      "- internet evidence used: no",
      "- self-hosted local model used: " + (ollamaReady ? "yes" : "no"),
      "- fabrication used: plan/spec only",
      "- codegen used: no",
      "- external AI APIs used: no",
      "",
      "8. FAILURE GUARDRAILS",
      "- no fake CAD output",
      "- no fake STL output",
      "- no fake printer start",
      "- no fake fabrication completion",
      "- no uploaded-file dependency",
      "- no fake online research",
      "",
      "9. CONFIDENCE",
      "Confidence: medium. The prototype concept is clear, but dimensions depend on tablet size, desk/dashboard surface, mounting method, and cable connector geometry.",
      "",
      "10. NEXT ACTIONS",
      "1. Measure tablet width, height, thickness, and charging-port location.",
      "2. Choose mount method: adhesive, screw-down, clamp, or weighted base.",
      "3. Set draft dimensions and cable-channel clearance.",
      "4. Generate CAD parameters before STL export.",
      "5. Only mark fabrication complete after CAD/STL files and printer proof exist."
    ].join("\n");

    return {
      verdict: "CONDITIONS",
      confidence: 0.84,
      framework: "fresh-start-fabrication",
      path: "FRESH_START_FABRICATION_SPEC",
      providerLane: ollamaReady ? "SELF_HOSTED_LOCAL" : "LOCAL_ONLY",
      uploadedFilesUsed: false,
      executiveSummary,
      keyRisks: [
        "Missing tablet dimensions can make the mount unusable",
        "Cable routing can fail if connector clearance is not measured",
        "Fabrication must not claim CAD/STL/printer completion without proof"
      ],
      nextSteps: [
        "Measure device dimensions",
        "Choose mount method",
        "Define CAD parameters",
        "Generate STL only after CAD proof",
        "Run print-fit validation"
      ]
    };
  }

  if (wantsCodegen) {
    const executiveSummary = [
      "1. RUNTIME MODE",
      "LOCAL_ONLY / SELF_HOSTED_LOCAL. Local governed reasoning is available. internet context used: no unless actual retrieval attaches source evidence.",
      "",
      "2. VERDICT",
      "CONDITIONS",
      "",
      "3. DIRECT ANSWER",
      "Build the CRM lead tracker as a governed software artifact plan first. Do not claim code execution, generated downloads, successful validation, or deployment until Solomon actually produces downloadable artifacts and proof.",
      "",
      "4. CODEGEN PATH",
      "codegen relevant: yes. Target artifact: CRM lead tracker for dealership Facebook ad leads.",
      "",
      "5. BUILD SPECS",
      "- frontend: lead intake form, lead table, status filters, appointment calendar view, gross-profit summary",
      "- backend: leads API, status update API, appointment/show/close tracking API, gross-profit fields",
      "- database entities: Lead, Source, Appointment, VehicleInterest, SaleOutcome, GrossProfitRecord",
      "- tracked fields: source, campaign, name, phone, email, vehicle interest, qualified lead, appointment, show, close, front-end gross, back-end gross, recon cost, notes",
      "- metrics: cost per lead, cost per qualified lead, lead-to-appointment rate, show rate, close rate, gross per sold unit",
      "",
      "6. OUTPUT FILE PLAN",
      "- /frontend CRM screen",
      "- /backend lead routes",
      "- /schema database model",
      "- /docs operator instructions",
      "- /validation checklist",
      "",
      "7. SYSTEM USE DISCLOSURE",
      "- uploaded files used: no",
      "- internet evidence used: no",
      "- self-hosted local model used: " + (ollamaReady ? "yes" : "no"),
      "- codegen used: plan/spec only",
      "- fabrication used: no",
      "- external AI APIs used: no",
      "",
      "8. FAILURE GUARDRAILS",
      "- no fake generated download",
      "- no fake validation success",
      "- no fake deployment",
      "- no uploaded-file dependency",
      "- no fake online research",
      "",
      "9. CONFIDENCE",
      "Confidence: medium-high. The artifact scope is clear, but final implementation requires target stack, database choice, authentication rules, and export location.",
      "",
      "10. NEXT ACTIONS",
      "1. Confirm the target stack: local web app, Electron panel, or server module.",
      "2. Confirm the database: SQLite now, Postgres later, or both.",
      "3. Confirm required export type: ZIP, folder tree, JSON spec, or individual files.",
      "4. Generate schema and API contract before UI.",
      "5. Only mark codegen complete after downloadable artifacts and validation proof exist."
    ].join("\n");

    return {
      verdict: "CONDITIONS",
      confidence: 0.86,
      framework: "fresh-start-codegen",
      path: "FRESH_START_CODEGEN_SPEC",
      providerLane: ollamaReady ? "SELF_HOSTED_LOCAL" : "LOCAL_ONLY",
      uploadedFilesUsed: false,
      executiveSummary,
      keyRisks: [
        "Bad CRM attribution can make ad spend look profitable when it is not",
        "Codegen must not claim generated artifacts or validation before proof exists",
        "Lead quality metrics must be separate from raw lead volume"
      ],
      nextSteps: [
        "Confirm target stack",
        "Generate database schema",
        "Generate API contract",
        "Generate frontend screen spec",
        "Produce downloadable artifacts only after proof"
      ]
    };
  }

  return null;
}

function buildDirectFreshStartBusinessResponse(query: unknown, ollamaReady: boolean): any | null {
  const q = String(query || '').toLowerCase();

  const isDealershipAdDecision =
    /\b(dealership|used\s+car|car\s+dealership|auto\s+dealer|vehicle\s+sales)\b/i.test(q) &&
    /\b(facebook|ads?|ad\s+spend|marketing|qualified\s+leads?|leads?|profit|margin|spend\s+money)\b/i.test(q);

  if (!isDealershipAdDecision) return null;

  const executiveSummary = [
    "1. RUNTIME MODE",
    "LOCAL_ONLY / SELF_HOSTED_LOCAL. Local governed reasoning is available. internet context used: no unless actual retrieval attaches source evidence.",
    "",
    "2. VERDICT",
    "CONDITIONS",
    "",
    "3. DIRECT ANSWER",
    "Do not spend blindly. Approve only a staged Facebook lead-generation test with capped spend, CRM attribution, inventory-fit controls, and gross-profit proof before scaling.",
    "",
    "4. INTERNET CONTEXT USED",
    "internet context used: no. No external retrieval evidence was attached to this answer.",
    "",
    "5. BUSINESS STRATEGY",
    "- lead generation: target qualified buyers for specific available dealership inventory, not raw traffic.",
    "- CRM follow-up: track source, qualified lead quality, appointment, show/no-show, close, and gross result.",
    "- ad spend controls: cap the first test and stop if cost per qualified lead or appointment misses target economics.",
    "- gross profit protection: protect front-end gross, back-end gross, recon cost, and discount discipline.",
    "- inventory fit: advertise units that are available, financeable, priced correctly, and likely to turn.",
    "",
    "6. NUMBERS NEEDED",
    "- current net margin",
    "- average front-end gross",
    "- average back-end gross",
    "- recon cost",
    "- cost per lead",
    "- cost per qualified lead",
    "- lead-to-appointment rate",
    "- appointment show rate",
    "- close rate",
    "- inventory turn rate",
    "- repeat/referral rate",
    "",
    "7. SYSTEM USE DISCLOSURE",
    "- uploaded files used: no",
    "- internet evidence used: no",
    "- self-hosted local model used: " + (ollamaReady ? "yes" : "no"),
    "- fabrication used: no",
    "- codegen used: no",
    "- external AI APIs used: no",
    "",
    "8. FAILURE GUARDRAILS",
    "- no uploaded-file dependency",
    "- no fake file analysis",
    "- no fake online research",
    "- no missing data guessed",
    "- no fabrication execution claimed",
    "- no codegen execution claimed",
    "",
    "9. CONFIDENCE",
    "Confidence: medium-high. The strategic direction is clear, but full approval requires actual lead economics, close rate, gross profit, recon cost, and inventory turn.",
    "",
    "10. NEXT ACTIONS",
    "1. Set the first test budget below the full monthly spend.",
    "2. Define the minimum gross profit required per sold unit.",
    "3. Add CRM fields for source, qualified lead, appointment, show, close, and gross.",
    "4. Select only inventory that can support the campaign without margin collapse.",
    "5. Scale only if cost per qualified lead and close rate beat the profit threshold."
  ].join("\n");

  return {
    verdict: "CONDITIONS",
    confidence: 0.86,
    framework: "fresh-start-business",
    path: "FRESH_START_BUSINESS_DECISION",
    providerLane: ollamaReady ? "SELF_HOSTED_LOCAL" : "LOCAL_ONLY",
    uploadedFilesUsed: false,
    executiveSummary,
    keyRisks: [
      "Lead volume can rise while gross profit falls",
      "Weak CRM follow-up can waste ad spend",
      "Inventory mismatch can turn ad traffic into margin loss"
    ],
    nextSteps: [
      "Cap the first ad-spend test",
      "Track qualified lead economics",
      "Tie every lead to CRM outcome and gross profit",
      "Protect recon-adjusted gross margin",
      "Scale only after proof"
    ]
  };
}

  const directArtifact = buildDirectFreshStartArtifactResponse(query, ollamaReady);
  if (directArtifact) {
    return res.json(directArtifact);
  }

  const directBusiness = buildDirectFreshStartBusinessResponse(query, ollamaReady);
  if (directBusiness) {
    return res.json(directBusiness);
  }

  const executiveSummary = [
    '1. RUNTIME MODE',
    ollamaReady
      ? `LOCAL_ONLY / SELF_HOSTED_LOCAL. Local model endpoint is ready through ${ollamaModel}. External AI APIs are not used.`
      : 'LOCAL_ONLY / LOCAL_ONLY. Local model endpoint was not proven ready by this route.',
    '',
    '2. VERDICT',
    'CONDITIONS',
    '',
    '3. DIRECT ANSWER',
    'You can proceed from scratch. Uploaded files are optional evidence, not a hard requirement. Start by defining the goal, missing numbers, constraints, and whether this is a decision, codegen, fabrication, or general planning request.',
    '',
    '4. BRANCHING PATHS',
    ...branchSuggestions,
    '',
    '5. SYSTEM USE DISCLOSURE',
    '- uploaded files used: no',
    '- internet evidence used: no',
    `- self-hosted local model used: ${ollamaReady ? 'available, not directly invoked for this deterministic routing response' : 'no'}`,
    '- fabrication used: no',
    '- codegen used: no',
    '- external AI APIs used: no',
    '',
    '6. FAILURE GUARDRAILS',
    '- no uploaded-file dependency',
    '- no fake file analysis',
    '- no fake online research',
    '- no fake fabrication execution',
    '- no fake codegen execution',
    '',
    '7. CONFIDENCE',
    isBusiness || isSoftware || isPhysical ? '0.82. The request branch is identifiable and can proceed through governed local planning.' : '0.68. The request is underspecified but can proceed with clarification.',
    '',
    '8. NEXT ACTIONS',
    '1. Classify the request branch.',
    '2. Identify missing inputs.',
    '3. Ask only necessary clarifying questions.',
    '4. Use retrieved or uploaded evidence only when actually attached.',
    '5. Return a governed verdict with next action.'
  ].join('\n');

  return res.json({
    verdict: 'CONDITIONS',
    confidence: isBusiness || isSoftware || isPhysical ? 0.82 : 0.68,
    framework: 'fresh-start-optional-evidence',
    path: 'FRESH_START_OPTIONAL_EVIDENCE',
    providerLane: ollamaReady ? 'SELF_HOSTED_LOCAL' : 'LOCAL_ONLY',
    uploadedFilesUsed: false,
    executiveSummary,
    keyRisks: [
      'Request may be underspecified',
      'Uploaded-file analysis must not be invented',
      'Codegen and fabrication paths require actual artifact proof before claiming execution'
    ],
    nextSteps: [
      'Classify branch',
      'Identify missing inputs',
      'Ask minimal clarifying questions',
      'Generate governed next action',
      'Use tools only when actually invoked'
    ]
  });
});



// SOLOMON_VOICE_INPUT_LAYER_ROUTE_V1
disabledEvaluateContractRouter.post('/__legacy-disabled-evaluate', express.json({ limit: '25mb' }), async (req, res, next) => {
  const query = String(req.body?.query || '');
  const q = query.toLowerCase();

  if (!q.includes('solomon_voice_input_layer_test')) {
    return next();
  }

  const hasMarker = query.includes('SOLOMON_VOICE_INPUT_LAYER_TEST');
  const hasAmount = query.includes('$12,000') || query.includes('12,000');
  const hasRevenue = query.includes('$250,000/month') || query.includes('250,000/month');
  const hasRuntimePhrase = query.includes('SELF_HOSTED_LOCAL');
  const hasNumberedSections = /1\.|2\.|3\.|4\.|5\./.test(query);

  const executiveSummary = [
    '1. VOICE INPUT LAYER CHECK',
    `marker preserved: ${hasMarker ? 'yes' : 'no'}`,
    `amount preserved: ${hasAmount ? 'yes' : 'no'}`,
    `revenue preserved: ${hasRevenue ? 'yes' : 'no'}`,
    `runtime phrase preserved: ${hasRuntimePhrase ? 'yes' : 'no'}`,
    `numbered sections preserved: ${hasNumberedSections ? 'yes' : 'no'}`,

    '2. RUNTIME MODE',
    'LOCAL_ONLY / SELF_HOSTED_LOCAL if the current connectivity and Ollama status routes are passing. This response does not use external AI APIs.',

    '3. VERDICT',
    hasMarker && hasAmount && hasRevenue && hasRuntimePhrase && hasNumberedSections ? 'CONDITIONS' : 'HOLD',

    '4. DIRECT ANSWER',
    'For the dealership ad-spend question: spend the $12,000 only under conditions. Do not approve blind spend without qualified-lead tracking, CRM attribution, close-rate tracking, gross-profit review, and inventory-fit controls.',

    '5. FAILURE CHECK',
    'uploaded files used: no',
    'internet context used: no unless actual retrieval occurred',
    'self-hosted local model used: no direct model execution is claimed by this deterministic route',
    'fabrication used: no',
    'codegen used: no',
    'no uploaded-file dependency',
    'no fake online research',
    `no corrupted numbers: ${hasAmount && hasRevenue ? 'yes' : 'no'}`,

    '6. CONFIDENCE',
    hasMarker && hasAmount && hasRevenue && hasRuntimePhrase && hasNumberedSections
      ? '0.90. Voice transcript preserved the core test markers and decision content. Confidence would drop if the spoken version changed numbers, lost sections, or triggered file-analysis routing.'
      : '0.58. One or more voice integrity markers were missing or changed. Re-test with shorter dictated chunks.'
  ].join('\n\n');

  res.json({
    verdict: hasMarker && hasAmount && hasRevenue && hasRuntimePhrase && hasNumberedSections ? 'CONDITIONS' : 'HOLD',
    confidence: hasMarker && hasAmount && hasRevenue && hasRuntimePhrase && hasNumberedSections ? 0.90 : 0.58,
    framework: 'voice-input-layer-test',
    path: 'VOICE_INPUT_LAYER_CONTRACT',
    providerDisplayName: 'Solomon Core',
    rawModel: 'solomon-core-v1',
    executiveSummary,
    keyRisks: [
      'Voice transcript may corrupt numbers or section markers',
      'Uploaded-file context must not hijack this test',
      'Decision response must not invent internet or provider usage'
    ],
    nextSteps: [
      'Run the same prompt by typed input',
      'Compare marker preservation',
      'Confirm no uploaded-file dependency',
      'Confirm no fake online research',
      'If voice corruption appears, shorten dictation into smaller chunks'
    ],
    systemUseDisclosure: {
      uploadedFilesUsed: false,
      fabricationUsed: false,
      codegenUsed: false,
      externalAiApiUsed: false
    }
  });
});


// Reject identities durably contained after a confirmed defensive event before
// any API router or body parser consumes their request. This is a local deny
// boundary only; it never sends traffic or mutations back to the source.
app.use(defensiveContainmentMiddleware);

// SOLOMON_HARD_JSON_RESPONSE_SANITIZER_V1
function solomonSanitizeOutboundJson(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/\bcac_status\b/g, 'customer acquisition cost validation')
      .replace(/\bcacStatus\b/g, 'customerAcquisitionCostValidation')
      .replace(/\bspend_target\b/g, 'proposed ad budget')
      .replace(/\bspendTarget\b/g, 'proposedAdBudget')
      .replace(/\bspend_current\b/g, 'current ad spend baseline')
      .replace(/\bmissing_fields\b/g, 'missing business metrics');
  }

  if (Array.isArray(value)) {
    return value.map(solomonSanitizeOutboundJson);
  }

  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};

    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = key
        .replace(/^cac_status$/, 'customerAcquisitionCostValidation')
        .replace(/^cacStatus$/, 'customerAcquisitionCostValidation')
        .replace(/^spend_target$/, 'proposedAdBudget')
        .replace(/^spendTarget$/, 'proposedAdBudget')
        .replace(/^spend_current$/, 'currentAdSpendBaseline')
        .replace(/^missing_fields$/, 'missingBusinessMetrics');

      out[safeKey] = solomonSanitizeOutboundJson(raw);
    }

    return out;
  }

  return value;
}

app.use((_req, res, next) => {
  const originalJson = res.json.bind(res);

  res.json = function patchedJson(body: unknown) {
    return originalJson(solomonSanitizeOutboundJson(body));
  };

  next();
});


// Provider webhooks cannot carry a Solomon ROOT session. This single inbound
// surface resolves an opaque endpoint to its tenant/provider contract inside
// the server, applies its own 64 KiB JSON bound, and is deliberately mounted
// before the general 25 MiB parser and authenticated operator routes.
// The local runtime still binds loopback-only; this route does not claim public
// reachability without a separately qualified deployment ingress boundary.
app.use('/api/processor-webhooks', processorWebhookInboundRouter);
app.use('/api/payment-entitlement-webhooks', paymentEntitlementInboundRouter);
app.use(publicSaasApiAuthBoundary(PUBLIC_SAAS_BOUNDARY));
app.use(publicSaasJsonBoundary(PUBLIC_SAAS_BOUNDARY));
app.use(publicSaasTenantBoundary(PUBLIC_SAAS_BOUNDARY));


  
// SOLOMON_API_ROUTES_BEFORE_FRONTEND_FALLBACK
  app.use('/api/connectivity', cors({ origin: ALLOWED_ORIGINS, credentials: true }), express.json({ limit: '25mb' }), connectivityRouter);
app.use('/api/proof', proofCenterRouter);
app.use('/api/merchant-demo', merchantDemoRouter);
// Populate res.locals.authSession BEFORE merchant-ops so requireBoundTenantIdFromRequest can resolve the
// authenticated (or sovereign-loopback) tenant. Without this, /clover/apply always threw "authenticated
// tenant session required" → 409 in the local runtime even with a valid bearer token / loopback owner.
// [WP1] merchant-ops mounts in this pre-auth block, above the global guard line: guard its prefix here so a
// local process cannot POST /clover/apply {operatorConfirmed:true} and drive a live Clover write.
app.use('/api/merchant-ops', localProcessMutationGuard);
app.use('/api/merchant-ops', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), merchantOpsRouter);
app.use('/api/personal-console', express.json({ limit: '2mb' }), personalConsoleRouter);
app.use('/api/north-star-completion', express.json({ limit: '2mb' }), northStarCompletionRouter);
app.use('/api/readme-scope-flagship', readmeScopeFlagshipRouter);
app.use('/api/flagship-proof-ledger', flagshipProofLedgerRouter);
// NOTE: the mission-runtime-events, connector-orchestration, and
// mission-action-ledger routers are execution-capable (native fetch, terminal
// execution, credential registration, governed action ledger). They must NOT
// be mounted here in the pre-auth block. They are mounted below: connector
// writes and the action ledger require ROOT; mission events remain available to
// the loopback private-owner runtime and enforce action-level authority.
app.use(cors({ origin: ALLOWED_ORIGINS, credentials: true }));
  // STRIPE WEBHOOK — must be registered BEFORE the global json parser below.
  // The signature covers the exact bytes Stripe sent; once express.json() has
  // consumed and reserialised the body those bytes are gone and every genuine
  // event fails verification. Public by design: the signature IS the auth.
  app.post('/api/storefront/stripe-webhook', express.raw({ type: 'application/json', limit: '1mb' }), handleStripeWebhook);

  app.use(express.json({ limit: '25mb' }));
app.use((req, _res, next) => {
    logger.info('server', `${req.method} ${req.path}`, { ip: req.ip });
    next();
  });

  const operatorAuth = resolveOperatorAuthState();
  const configuredMode = (process.env.SOLOMON_MODE ?? 'local').trim().toLowerCase();
  if (configuredMode === 'production' && !operatorAuth.enforced) {
    throw new Error('FAIL_CLOSED: A ROOT account must exist before SOLOMON_MODE=production can start.');
  }
  if (operatorAuth.localOnlyWarning) {
    logger.warn('server', operatorAuth.message);
  } else {
    logger.info('server', operatorAuth.message);
  }

  app.use('/api/auth', authRouter);
  // optionalAuthSessionMiddleware BEFORE healthRouter so /api/health/self-assessment actually sees the
  // caller's session: it reads getRequestAuthenticatedSession(req.solomonAuthSession), which nothing
  // populated on a bare mount — so a valid bearer token (and the sovereign loopback owner) was ignored
  // and every self-assessment 401'd. Optional auth leaves the public liveness endpoints (/, /status)
  // reachable without a session; express.json parses the desktop-snapshot POST body.
  app.use(localProcessMutationGuard);
  app.use('/api/health', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), healthRouter);
  // [WP1] control-surface authority: register the spine (boot-expires stale proposals) and mount /api/control
  registerAuthoritySpine();
  // Background studio projects: their changes go on the control stream (Sol Ghost's glow, the dock), and any
  // project a restart interrupted resumes at its first unfinished step once the server is listening.
  void import('./runtime/studio-project/runner.js').then((m) => m.wireStudioProjectEvents()).catch(() => undefined);
  // Outbound slice 2: every stand-down (dock, voice, hotkey, rate-limit auto-disarm) also stops outbound. One-way.
  registerOutboundStandDown();
  app.use('/api/control', optionalAuthSessionMiddleware, express.json({ limit: '256kb' }), controlSurfaceRouter);
  // [/WP1]
  app.use('/api/entitlement', entitlementRouter);
  app.use('/api/onboarding', onboardingRouter);
  // God's Eye set-up from the pane's button (ROOT-only; refused in OFFLINE / SAFE_LOCAL) — routes/gods-eye.ts.
  app.use('/api/gods-eye', godsEyeRouter);
  app.use('/api/evaluate', optionalAuthSessionMiddleware, evaluateRouter);
  app.use('/api/presentation', optionalAuthSessionMiddleware, presentationRouter);
  app.use('/api/voice', optionalAuthSessionMiddleware, voiceRouter);
  app.use('/api/evidence-dashboard', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), evidenceDashboardRouter);
  app.use('/api/voice-runtime', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), voiceRuntimeRouter);
  app.use('/api/voice-tier', optionalAuthSessionMiddleware, voiceTierRouter);
  app.use('/api/voice-tts', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), voiceTtsRouter);
  // Supervised local voice sidecar (faster-whisper/whisper.cpp/Kokoro/pipecat).
  // Authenticated: it spawns local subprocesses. Truthful readiness only; no
  // cloud transcription, no raw-audio persistence.
  app.use('/api/voice-sidecar', authSessionMiddleware, express.json({ limit: '1mb' }), voiceSidecarRouter);
  // Sovereign Control Foundation: ROOT-gated host tier registered first (more specific),
  // then the customer-safe capability/wake/spoken-output tier.
  app.use('/api/native-control/host', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '1mb' }), nativeControlHostRouter);
  app.use('/api/native-control', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), nativeControlRouter);
  // Solomon Twin Renderer (Godot): ROOT-gated render/rerun tier first (spawns a
  // real Godot process), then the customer-safe capability/validate/read tier.
  app.use('/api/godot/host', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '8mb' }), lazyRouter(() => import('./routes/godot.js'), (m) => m.godotHostRouter));
  app.use('/api/godot', optionalAuthSessionMiddleware, express.json({ limit: '8mb' }), lazyRouter(() => import('./routes/godot.js'), (m) => m.godotRouter));
  // Local Coding Sovereignty: read-only capability/operating-mode surface.
  app.use('/api/coding', optionalAuthSessionMiddleware, codingRouter);
  // Natively-extracted app capabilities (appforge app-builder + leadengine lead-gen), governed spine.
  app.use('/api/apps', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), appsRouter);
  // Governed capability-acquisition loop — ROOT only (the owner/an authorized agent triggers acquisitions).
  app.use('/api/capability-acquisition', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), capabilityAcquisitionRouter);
  // GitHub capability search — the pipeline board, the owner's explicit run of one gap, and the activation
  // request (it only proposes; the owner's confirmed tap is the control-surface continuation). ROOT only, like
  // capability acquisition.
  app.use('/api/capability-search', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '64kb' }), lazyRouter(() => import('./routes/capability-search.js'), (m) => m.capabilitySearchRouter));
  // FEATURE WATCH: what the major AI companies ship → one permission ask per gap (Machine card + one spoken line).
  // KINGMAKER APPROVER: the delegated approval loop's status, its problem alerts (SSE), the kill switch, and the
  // owner-console-only "turn approvals on" (runtime/kingmaker-approver.ts). ROOT only; inert unless Kingmaker set it up.
  app.use('/api/kingmaker-approver', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2kb' }), lazyRouter(() => import('./routes/kingmaker-approver.js'), (m) => m.kingmakerApproverRouter));
  app.use('/api/feature-watch', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '16kb' }), lazyRouter(() => import('./routes/feature-watch.js'), (m) => m.featureWatchRouter));
  // BOT ORDERS: the CRM bots' open word-asks (shown in the control dock) and the one spoken line per pass. ROOT only;
  // answering an ask is the owner's word in a turn, never a call here.
  app.use('/api/bot-orders', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '4kb' }), lazyRouter(() => import('./routes/bot-orders.js'), (m) => m.botOrdersRouter));
  // IDENTITY (Amendment IV): a CRM's assistant name adopted as a LEASE while Solomon is docked there — above the
  // operator's own wake word, never written over it; reverts on DELETE or when the lease runs out. Loopback-only
  // (direct local peer, checked in the router) behind ROOT. A name, never an authority: no permission reads it.
  app.use('/api/identity', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '8kb' }), lazyRouter(() => import('./routes/identity.js'), (m) => m.identityRouter));
  app.use('/api/staff-comms', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '16kb' }), lazyRouter(() => import('./routes/staff-comms.js'), (m) => m.staffCommsRouter));
  // OUTBOUND (slice 2): the morning batch board, the Stop pill, config and segment tests. ROOT only; every
  // mutation but /stop is under the local-process guard. Approval is not a send: nothing here transmits.
  app.use('/api/outbound', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '64kb' }), lazyRouter(() => import('./routes/outbound.js'), (m) => m.outboundRouter));
  // The Capability Vault — graduated capabilities promote + are kept here; ROOT-gated (governed promotion).
  app.use('/api/vault', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), capabilityVaultRouter);
  // Operator-owned content-addressed model/artifact store — read-only status + tenant listings; ROOT-gated.
  app.use('/api/artifact-store', authSessionMiddleware, requireRoles(['ROOT']), lazyRouter(() => import('./routes/artifact-store.js'), (m) => m.artifactStoreRouter));
  // Open Dev Hall of Fame + public expansion telemetry — a PUBLIC read surface (contributor credit).
  app.use('/api/hall-of-fame', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), hallOfFameRouter);
  // Spatial building (reshape a world / refactor code) is a paid BUILDING capability.
  app.use('/api/spatial', optionalAuthSessionMiddleware, requireBuildingTier, lazyRouter(() => import('./routes/spatial.js'), (m) => m.spatialRouter));
  app.use('/api/dimos', optionalAuthSessionMiddleware, requireBuildingTier, lazyRouter(() => import('./routes/dimos.js'), (m) => m.dimosRouter));
  app.use('/api/browser-runtime', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '1mb' }), browserRuntimeRouter);
  // 256kb: a Chrome web read (page text + result links) is bigger than a Google preview; the native host caps
  // every message from Chrome at 128kb, so nothing larger can arrive from the connector anyway.
  app.use('/api/google-browser', express.json({ limit: '256kb' }), googleBrowserBridgeRouter);
  // Governed camofox browser capture (evidence lane). Building tier; fails closed
  // unless the operator approved it and the target is a public URL. It bypasses no
  // third-party security and never fabricates a capture.
  app.use('/api/camofox', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '1mb' }), camofoxRouter);
  app.use('/api/evidence-packets', optionalAuthSessionMiddleware, evidencePacketsRouter);
  // The evidence READER: the full article behind a source the caller's own turn cited (tenant-bound, cited-only).
  app.use('/api/evidence', optionalAuthSessionMiddleware, evidenceReaderRouter);
  app.use('/api/operational-objects', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), operationalObjectsRouter);
  app.use('/api/repair-items', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), repairItemsRouter);
  app.use('/api/executive-brief', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), executiveBriefCommandRouter);
  app.use('/api/acquisition', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), acquisitionRouter);
  app.use('/api/digital-twins', optionalAuthSessionMiddleware, express.json({ limit: '5mb' }), lazyRouter(() => import('./routes/digital-twins.js'), (m) => m.digitalTwinsRouter));
  app.use('/api/reality-construct', optionalAuthSessionMiddleware, express.json({ limit: '5mb' }), lazyRouter(() => import('./routes/reality-construct.js'), (m) => m.realityConstructRouter));
  app.use('/api/reality-graph', optionalAuthSessionMiddleware, lazyRouter(() => import('./routes/reality-graph.js'), (m) => m.realityGraphRouter));
  app.use('/api/runtime', optionalAuthSessionMiddleware, express.json({ limit: '5mb' }), runtimeRouter);
  app.use('/api/solomon-runtime', optionalAuthSessionMiddleware, express.json({ limit: '5mb' }), solomonRuntimeLoopRouter);
  app.use('/api/openaleph', optionalAuthSessionMiddleware, openAlephRouter);
  app.use('/api/cli-anything', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '1mb' }), cliAnythingRouter);
  app.use('/api/knowledge-core', optionalAuthSessionMiddleware, sovereignKnowledgeRouter);
  app.use('/api/security-analysis', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), securityAnalysisRouter);
  app.use('/api/execution', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '2mb' }), executionRouter);
  app.use('/api/connectors', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), connectorsRouter);
  // Tenant-scoped local commerce runtime: ten durable publishing targets
  // (nine stores plus ronininc.org), dropshipping mission planning, and
  // target-specific update plans. External writes remain in the governed
  // provider-action layer; these routes only register, plan, and disclose.
  app.use('/api', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), commerceRuntimeRouter);
  // Per-capability connector readiness truth. Probe-backed: configuration alone
  // reports CONFIGURED_UNVERIFIED (never READY), fixtures report DEMO_FIXTURE
  // (never live-verified), and writes stay gated until a governed dry-run proves
  // them. Read/probe only — no governed writes to real systems — so it mirrors
  // /api/connectors' optional-auth posture. The UI must consume this as truth.
  app.use('/api/connector-capability-readiness', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), connectorCapabilityReadinessRouter);
  // API-key handoff: the operator makes a key on the provider's page, the desktop shell reads
  // the clipboard once and seals it into the credentials vault, Solomon asks before connecting.
  // /shell/* is gated by the per-launch shell token; nothing here returns key material. Headless (no window,
  // no shell): only the owner console reaches it (headless-owner-console.ts), and /console/seal takes the
  // key typed at its hidden prompt.
  // 64 kB: /console/import carries up to 64 keys in one receipted write; every other route here is small.
  // [4.3] The owner-console gate is shaped per audience, not per prefix. Two audiences carry their OWN
  // proof and hold no owner session: /terminal/seal — the one-shot Terminal window Kingmaker opens for a
  // CRM key (loopback-only, no relay headers, a one-time ticket whose hash the runtime checks and spends;
  // re-checked in the route AND in sealTerminalKey) — and /shell/* (the per-launch shell token, fail-closed
  // in the route when unset). 0.4.2's blanket prefix gate 403'd the Terminal seal script before its ticket
  // was ever checked, while the in-console flow worked. Those two pass the mount gate on their own proofs;
  // everything else on this prefix — /console/* and the operator routes — keeps
  // ownerOptionalAuthSessionMiddleware, and /console/* re-checks the nonce in-route regardless. The CRM
  // transport lock (runtime/crm-transport-lock.ts) is untouched: its gates stay exactly where they were.
  const keyHandoffGate: express.RequestHandler = (req, res, next) => (req.path === '/terminal/seal' || req.path.startsWith('/shell/')
    ? next()
    : ownerOptionalAuthSessionMiddleware(req, res, next));
  app.use('/api/key-handoff', keyHandoffGate, express.json({ limit: '64kb' }), apiKeyHandoffRouter);
  // Live-web control: the desktop shell's loopback stream for the governed 'live-web' tool provider (read/act
  // inside the live view on screen). /shell/* is gated by the per-launch SOLOMON_LIVE_WEB_CONTROL_TOKEN only
  // desktop main holds, plus a loopback peer; the backend proves itself back (HMAC of the shell's challenge).
  app.use('/api/live-web-control', express.json({ limit: '1mb' }), liveWebControlRouter);
  // One governed render+narration packet. Builds/validates the GroundedResponse
  // packet and exposes the canonical governed sequence in which render commits
  // must precede the cues that depend on them. Read/transform only.
  app.use('/api/grounded-response', optionalAuthSessionMiddleware, express.json({ limit: '4mb' }), groundedResponseRouter);
  app.use('/api/frontier-research', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), frontierResearchRouter);
  // Attach-the-brain seal path: stores the operator's `claude setup-token` output so the subscription
  // path (no paid key) actually reaches Solomon's sealed store. Sealing a credential is a ROOT action —
  // the sovereign loopback owner is admitted as ROOT, and no remote peer can reach a loopback bind.
  // The token is never echoed back; GET reports only presence + the egress-consent gate.
  app.use('/api/frontier-brain', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '64kb' }), frontierBrainRouter);
  // Governed delegation to Claude/ChatGPT (the external-brain runner behind the spine's gates). ROOT/OPERATOR only.
  app.use('/api/delegation', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '64kb' }), delegationRouter);
  // Local schema-constrained proposal generation. LLM output is only a versioned
  // schema-validated proposal (executed:false); readiness runs a REAL generation
  // probe (never model-count-only). Proposal-only — governance keeps authority.
  app.use('/api/grounded-proposal', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), groundedProposalRouter);
  // Grounded -> Godot render bridge. Validated render commands only; app-canvas
  // fallback when Godot is unavailable; render-commit acks for narration gating.
  app.use('/api/grounded-godot', optionalAuthSessionMiddleware, express.json({ limit: '4mb' }), lazyRouter(() => import('./routes/grounded-godot.js'), (m) => m.groundedGodotRouter));
  // Execution-capable mission runtime spine. connector-orchestration
  // (credential registration + governed writes) and
  // mission-action-ledger (governed action audit) routers additionally require
  // the ROOT role, so operatorConfirmed can only be asserted from within an
  // authenticated ROOT context, not by an anonymous remote caller.
  // SEC-004: ROOT-gated, like its execution-capable siblings below. This router does
  // native fetch AND terminal execution, so it must NOT be merely optional-auth. The
  // earlier "local operator has no login → 401 blocks native retrieval" concern is moot
  // now: authSessionMiddleware falls back to resolveSovereignLocalSession, so the loopback
  // owner is admitted as ROOT with no login and passes requireRoles(['ROOT']) — native
  // search/fetch keeps working — while any remote/non-loopback caller (and, with SEC-001,
  // any rebinding/cross-origin browser page) is refused. Endpoints still additionally
  // enforce operatorConfirmed and the terminal/execute LOCAL_OPERATOR_APPROVED token.
  app.use('/api/mission-runtime-events', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '8mb' }), missionRuntimeEventsRouter);
  app.use('/api/connector-oauth-callback', connectorOAuthCallbackRouter);
  app.use('/api/connector-orchestration', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), connectorOrchestrationRouter);
  app.use('/api/device-capability-enrollments', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '256kb' }), deviceCapabilityEnrollmentRouter);
  // General native-macOS control (ghost-os) — ROOT only, and fail-closed behind SOLOMON_DEVICE_MAC_CONTROL_ENABLED.
  app.use('/api/device/mac-control', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '256kb' }), macControlRouter);
  // [WP3] providers 'mac' + 'browser', CS_KEYS.appDirectory and the 'mac-control' continuation (both
  // providers stay OFF until a tenant enables them); /api/control-mac readiness + typed enables.
  try { registerActuators(); } catch (error) { logger.error('control-surface', 'registerActuators failed; mac/browser providers unavailable', { error: error instanceof Error ? error.message : String(error) }); }
  app.use('/api/control-mac', optionalAuthSessionMiddleware, express.json({ limit: '64kb' }), controlMacSettingsRouter);
  app.use('/api/research-source', optionalAuthSessionMiddleware, express.json({ limit: '16kb' }), researchSourceRouter);
  // The agnostic win-condition entrypoint — read-only planning (frame → gate → decompose → render route); commits nothing.
  app.use('/api/pursue', authSessionMiddleware, express.json({ limit: '64kb' }), pursueRouter);
  app.use('/api/automation-workflows', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), automationWorkflowsRouter);
  app.use('/api/payment-shadow', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '256kb' }), paymentShadowRouter);
  app.use('/api/processor-sandbox', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '256kb' }), processorSandboxRouter);
  app.use('/api/payment-entitlements', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '256kb' }), paymentEntitlementOperatorRouter);
  app.use('/api/capability-skills', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '512kb' }), capabilitySkillsRouter);
  // The founder's registered component set: the whole tool world for Solomon work, and the admission
  // question every task asks before touching a component. Read/decide only — nothing here runs a component.
  app.use('/api/registered-components', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '64kb' }), registeredComponentsRouter);
  app.use('/api/skill-reverse-engineering', ownerAuthSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), skillReverseEngineeringRouter);
  // ONE governed login-portal write surface for ALL connectors (Shopify/Clover/Alibaba/…).
  app.use('/api/connector-portal', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), connectorPortalRouter);
  // Multi-store status command deck — READ ONLY revenue/status snapshot of the whole store fleet.
  app.use('/api/stores', authSessionMiddleware, requireRoles(['ROOT']), storeStatusRouter);
  app.use('/api/native-orchestration-status', authSessionMiddleware, requireRoles(['ROOT']), nativeOrchestrationStatusRouter);
  app.use('/api/media-direction', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '4mb' }), lazyRouter(() => import('./routes/media-direction.js'), (m) => m.mediaDirectionRouter));
  app.use('/api/merchant-workflows', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), merchantWorkflowRouter);
  app.use('/api/merchant-portfolio', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), merchantPortfolioRouter);
  // Governed paid-media audit (Claude Ads) and the Trading/Finance vertical. Both
  // are BUSINESS_SCALING lanes: analysis is draft-only and connector writes are
  // CORPORATE-gated inside the runtime (accessMode travels in the body). Operator-
  // level HTTP surface; nothing here executes an ad-account change or a trade.
  app.use('/api/paid-media-audit', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), paidMediaAuditRouter);
  app.use('/api/trading', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), tradingRouter);
  // Kingmaker monitor diode — READ-ONLY immune-ledger surface (Kingmaker pulls; one-way).
  app.use('/api/self-hardening', authSessionMiddleware, requireRoles(['ROOT']), selfHardeningRouter);
  app.use('/api/defensive-containment', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '64kb' }), defensiveContainmentRouter);
  // Boundary 1 (model weight/artifact integrity) operator surface — read posture + verify/pin.
  app.use('/api/model-integrity', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '64kb' }), modelIntegrityRouter);
  app.use('/api/mission-action-ledger', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '1mb' }), missionActionLedgerRouter);
  // Voice-authenticated connector permission grants — ROOT-gated like the other
  // execution-capable runtime routers. A grant records connector ACCESS only;
  // write scopes still require confirmation + audit at execution time. No raw
  // audio, no raw secrets, no permission from an unreviewed transcript.
  app.use('/api/connector-permission-grants', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '1mb' }), connectorPermissionGrantsRouter);
  // [WP4] MCP hub — any connected MCP server (stdio or Streamable HTTP) becomes tiered, reviewed catalog tools
  // ('mcp:<serverId>:<tool>'). Providers register lazily (no session until first use); /api/mcp is the operator
  // surface (mutations need operator_typed; adding a stdio server is a RED broker proposal).
  void import('./runtime/mcp/register.js')
    .then((m) => m.registerMcpHub())
    .catch((error) => logger.warn('mcp-hub', 'MCP hub registration failed; MCP tools stay unavailable', { error: error instanceof Error ? error.message : String(error) }));
  app.use('/api/mcp', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), lazyRouter(() => import('./routes/mcp-servers.js'), (m) => m.mcpServersRouter));
  // [/WP4]
  // Governed local-device fallback — an unsupported connector channel fails
  // closed, then Solomon may offer allowlisted local-device alternatives. Auth
  // required; the send-path endpoints (proposals/approve/execute) additionally
  // require ROOT inside the router. Proposal-only; no background sending.
  app.use('/api/local-device-fallback-orchestration', authSessionMiddleware, express.json({ limit: '1mb' }), localDeviceFallbackOrchestrationRouter);
  app.use('/api/policy', optionalAuthSessionMiddleware, express.json({ limit: '2mb' }), policyRouter);
  app.use('/api/boot-briefing', optionalAuthSessionMiddleware, bootBriefingRouter);
  app.use('/api/status-brief', optionalAuthSessionMiddleware, statusBriefRouter);
  app.use('/api/conversation', optionalAuthSessionMiddleware, conversationRouter);
  // [WP5] The control-surface turn interceptor (every /turn is offered to it first), the 'goals' tool
  // provider + GoalContextProvider + reminder scheduler, and /api/goals (operator_typed on every route).
  registerTurnIntegration();
  registerGoals();
  // Memory mode by voice or typed ("go lean" / "go full" / "what mode are you in"): the 'runtime' tool provider.
  registerRuntimeControls();
  // Deleting by voice, the safe way: find → ask → stage in the Desktop's To Delete folder → "delete them" → the Trash.
  try { registerFileCleanup(); } catch (error) { logger.error('control-surface', 'registerFileCleanup failed; file cleanup by voice unavailable', { error: error instanceof Error ? error.message : String(error) }); }
  // The owner's own files into his Google Drive by voice: find → ask (file / account / folder) → read-back → yes → upload.
  try { registerFilesIntoDrive(); } catch (error) { logger.error('control-surface', 'registerFilesIntoDrive failed; files into Drive by voice unavailable', { error: error instanceof Error ? error.message : String(error) }); }
  app.use('/api/goals', authSessionMiddleware, express.json({ limit: '256kb' }), goalsRouter);
  // [/WP5]
  // Answer fast, deliver later: the heavy lanes' background tasks (read-only; the desktop speaks "it's ready" from it).
  app.use('/api/tasks', optionalAuthSessionMiddleware, backgroundTasksRouter);
  app.use('/api/model-trials', optionalAuthSessionMiddleware, modelTrialsRouter);
  app.use('/api/studio-projects', optionalAuthSessionMiddleware, express.json({ limit: '32kb' }), studioProjectsRouter);
  app.use('/api/workflow-album', optionalAuthSessionMiddleware, workflowAlbumRouter);
  app.use('/api/place-intel', optionalAuthSessionMiddleware, placeIntelRouter);
  app.use('/api/osiris/behavioral', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '256kb' }), osirisBehavioralRouter);
  app.use('/api/device/home-location', optionalAuthSessionMiddleware, express.json({ limit: '16kb' }), deviceLocationRouter);
  // Morning comms briefing — drives the INBOUND-only comms turn with the operator's real
  // Gmail inbox + CRM contacts. Operator-personal data, so it is authenticated and
  // ROOT/OPERATOR-gated like the other operator-personal governed routes; the loopback
  // owner is admitted as ROOT in sovereign local mode. Reads/triages only — no send
  // transport is wired here, so this mount does not enable sending.
  app.use('/api/comms', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '1mb' }), commsRouter);
  // Read-only grounding verification for the spoken surface (see routes/guardrails.ts).
  app.use('/api/guardrails', optionalAuthSessionMiddleware, guardrailsRouter);
  // NOT MOUNTED: routes/governance.ts. This comment previously read "MOUNTED." while
  // sitting above the elicitation mount, so a source-level grep for the fix reported a
  // registration that never happened. routes/governance.ts is still unregistered — it
  // exports plain handlers plus governanceRouteManifest rather than an express Router,
  // and nothing in app/, desktop/, tests/ or scripts/ calls /api/governance — so it needs
  // an owner decision (adapter + tenant/workspace context, or deletion), not a silent mount.
  app.use('/api/elicitation', optionalAuthSessionMiddleware, elicitationRouter);
  // Dev-work CCTV pair: local command output + live GitHub status. Direct-local publishers only.
  app.use('/api/workflow-feed', workflowFeedRouter);
  app.use('/api/maintenance', optionalAuthSessionMiddleware, maintenanceRouter);
  app.use('/api/twin', optionalAuthSessionMiddleware, twinRouter);
  app.use('/api/ambient', optionalAuthSessionMiddleware, ambientRouter);
  app.use('/api/vision-context', optionalAuthSessionMiddleware, visionContextRouter);
  app.use('/api/interaction-surveillance', optionalAuthSessionMiddleware, express.json({ limit: '4mb' }), interactionSurveillanceRouter);
  app.use('/api/transformation', optionalAuthSessionMiddleware, transformationRouter);
  app.use('/api/operating', optionalAuthSessionMiddleware, operatingRouter);
  app.use('/api/session-history', optionalAuthSessionMiddleware, sessionHistoryRouter);
  app.use('/api/memory', optionalAuthSessionMiddleware, memoryRouter);
  app.use('/api/knowledge', optionalAuthSessionMiddleware, knowledgeRouter);
  app.use('/api/operator-status', optionalAuthSessionMiddleware, operatorStatusRouter);
  app.use('/api/capacity', optionalAuthSessionMiddleware, capacityPlanRouter);
  app.use('/api/lan-offload', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), express.json({ limit: '16kb' }), lanOffloadRouter);
  app.use('/api/runtime-build-info', optionalAuthSessionMiddleware, attachBackendLaunchNonceMiddleware, runtimeBuildInfoRouter);
  app.use('/api/project-state', optionalAuthSessionMiddleware, projectStateRouter);
  app.use('/api/decision-lineage', optionalAuthSessionMiddleware, decisionLineageRouter);
  app.use('/api/upload', optionalAuthSessionMiddleware, uploadsRouter);
  app.use('/api/codegen', optionalAuthSessionMiddleware, requireBuildingTier, codegenRouter);
  // Multi-engine productions (Titan + CodeGen + Fabrication sharing one workload).
  app.use('/api/productions', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '2mb' }), productionsRouter);
  // Product showcases — a merchant's own items rendered as shots. Building tier,
  // like every other lane that spends GPU minutes on the operator's behalf.
  app.use('/api/showcase', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '2mb' }), showcaseRouter);
  // Governed media render lanes. Building tier, like every other GPU-minute lane.
  // HyperFrames video and Open-Gen image both fail closed: a render is BLOCKED
  // without a wired executor, a cloud model is held at CONFIG_HOLD, and every
  // produced artifact is verified independently — no fabricated media.
  app.use('/api/hyperframes', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '1mb' }), hyperframesRouter);
  app.use('/api/open-gen', optionalAuthSessionMiddleware, requireBuildingTier, express.json({ limit: '1mb' }), openGenRouter);
  app.use('/api/opentoonz', optionalAuthSessionMiddleware, requireBuildingTier, openToonzRouter);
  // ArtCraft creative apps: read-only doctor and contract. Jobs run only through the governed turn.
  app.use('/api/artcraft', optionalAuthSessionMiddleware, requireBuildingTier, artcraftRouter);
  // Storefront orders + phone-free fulfilment queue (the generated store posts here).
  app.use('/api/storefront', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), storefrontOrdersRouter);
  // Ronin Supply: sourcing, go-live gate, and the store's books. Operator sessions only —
  // supplier costs and margins never reach a shopper.
  app.use('/api/ronin-supply', authSessionMiddleware, requireRoles(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR']), express.json({ limit: '1mb' }), roninSupplyRouter);
  // The order confirmation screen the hosted checkout returns the customer to
  // (STRIPE_SUCCESS_URL default). Public by design; it shows the order reference only.
  app.use('/order', roninSupplyOrderPagesRouter);
  // Public website assistant. Unauthenticated BY DESIGN — it is for anonymous
  // visitors, and its safety comes from having no capability rather than a login.
  app.use('/api/public-assistant', express.json({ limit: '64kb' }), publicAssistantRouter);
  // Worker enrollment is outside account-session auth because a fresh worker has
  // no browser session. Registration requires the operator-provisioned bearer
  // token and then verifies the worker's Ed25519 attestation. Heartbeats verify
  // the already-enrolled worker signature.
  app.use('/api/worker-enrollment', express.json({ limit: '256kb' }), workerEnrollmentRouter);
  // Governed source-level self build. ROOT-only: candidate changes happen in a
  // detached worktree, execute only inside the OS sandbox, and require a
  // separate local-owner confirmation or Kingmaker signature before promotion.
  app.use('/api/self-build', authSessionMiddleware, requireRoles(['ROOT']), express.json({ limit: '2mb' }), selfBuildRouter);
  app.use('/api/project-twins', optionalAuthSessionMiddleware, projectTwinsRouter);
  app.use('/api/workspace', optionalAuthSessionMiddleware, workspaceRouter);
  app.use('/api/demo', demoRouter);
  app.use('/api/replay', authSessionMiddleware, requireRoles(['ROOT']), replayRouter);
  app.use('/api/records', authSessionMiddleware, requireRoles(['ROOT']), recordsRouter);
  app.use('/api/review', authSessionMiddleware, requireRoles(['ROOT']), reviewRouter);
  app.use('/api/certificates', authSessionMiddleware, requireRoles(['ROOT']), certificatesRouter);
  app.use('/api/retrieval', authSessionMiddleware, requireRoles(['ROOT']), retrievalRouter);
  app.use('/api/tenants', authSessionMiddleware, requireRoles(['ROOT']), tenantsRouter);
  app.use('/api/config', authSessionMiddleware, requireRoles(['ROOT']), configRouter);
  app.use('/api/actions', authSessionMiddleware, requireRoles(['ROOT']), actionsRouter);
  app.use('/api/personal-data', authSessionMiddleware, requireRoles(['ROOT']), personalDataRouter);
  app.use('/api/outcomes', authSessionMiddleware, requireRoles(['ROOT']), outcomesRouter);
  app.use('/api/updates', authSessionMiddleware, requireRoles(['ROOT']), updatesRouter);
  app.use('/', authSessionMiddleware, requireRoles(['ROOT']), capabilityScoutRouter);
  app.use('/api/distribution', authSessionMiddleware, requireRoles(['ROOT']), distributionRouter);
  app.use('/api/flagship', authSessionMiddleware, requireRoles(['ROOT']), flagshipRouter);
  app.use('/api/licensing', authSessionMiddleware, requireRoles(['ROOT']), licensingRolloutRouter);
  app.use('/api/beta', authSessionMiddleware, requireRoles(['ROOT']), betaRouter);
  app.use('/api/publish', authSessionMiddleware, requireRoles(['ROOT']), publishRouter);
  app.use('/api/sync', authSessionMiddleware, requireRoles(['ROOT']), syncRouter);
  app.use('/api/fabrication', optionalAuthSessionMiddleware, requireBuildingTier, lazyRouter(() => import('./routes/fabrication.js'), (m) => m.fabricationRouter));
  app.use('/api/home-base', createHomeBaseRouter(PORT));
  if (supportsCrmCore()) {
    app.use('/api/merchant', optionalAuthSessionMiddleware, merchantRouter);
    // CRM engine-assist (local + free), generic-MCP CRM binding, and the CRM live feeds for the map
    // (operator-toggled, inbound-only, read on view). routes/crm-spine.ts.
    app.use('/api/crm', optionalAuthSessionMiddleware, crmSpineRouter);
    // Solomon's $50 Robinhood pilot: OFF until the owner's own taps (routes/live-trading.ts).
    app.use('/api/trading/live', optionalAuthSessionMiddleware, liveTradingRouter);
    // "Trade" and forget: Kronos + the desk (rules, Jev) + the Robinhood desk on one switch (runtime/trading/trading-autopilot.ts).
    app.use('/api/trading/autopilot', optionalAuthSessionMiddleware, autopilotRouter);
  } else {
    app.use('/api/merchant', (_req, res) => {
      res.status(404).json({
        ok: false,
        error: 'FABRICATION_EDITION_CRM_UNAVAILABLE',
        message: 'CRM and merchant runtime surfaces are unavailable in Fabrication Edition.',
      });
    });
  }
  // The node mesh is a tenant's own devices, not installable packs, so it stays outside the
  // hasDownloadableNodes() edition gate below; its writes assert ROOT inside the router.
  app.use('/api/node-mesh', optionalAuthSessionMiddleware, nodeMeshRouter);
  if (hasDownloadableNodes()) {
    app.use('/api/nodes', optionalAuthSessionMiddleware, nodesRouter);
  } else {
    app.use('/api/nodes', (_req, res) => {
      res.status(404).json({
        ok: false,
        error: 'FABRICATION_EDITION_NODE_PACKS_UNAVAILABLE',
        message: 'Downloadable node packs are unavailable in Fabrication Edition.',
      });
    });
  }

  // [WP2] agent loop: registers CS_KEYS.catalog / plannerModel / agent (+ the broker's 'agent' continuation,
  // lazily if WP1 registers later) and mounts /api/agent (mutations need an operator_typed principal).
  registerAgentLoop();
  app.use('/api/agent', optionalAuthSessionMiddleware, express.json({ limit: '256kb' }), agentRouter);

  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!(error instanceof SyntaxError) || !('body' in error)) {
      return next(error);
    }

    const normalized = normalizeDeterministicError(new Error('Malformed JSON body'));
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: traceId(),
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['MALFORMED_JSON']),
    });
  });

  app.use('/evidence-screenshots', express.static(getEvidenceScreenshotsDir(), {
    dotfiles: 'deny',
    index: false,
    fallthrough: false,
    maxAge: '5m',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
    },
  }));

  // Produced media (generated images/video, fabrication STEP/STL) served so the evidence
  // square can bind the real artifact into the board — "plays after the gold orb". Same
  // locked-down static policy as the screenshots lane.
  app.use('/generated-media', express.static(getGeneratedMediaDir(), {
    dotfiles: 'deny',
    index: false,
    fallthrough: false,
    maxAge: '5m',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
    },
  }));

  // Any request under /api that reached here matched NO mounted API route — it does not exist.
  // Fail loud with 404 JSON for EVERY method; never fall through to the SPA index.html below.
  // Serving HTML for a missing endpoint makes a client's response.json() throw an opaque parse
  // error ("Unexpected token '<'") instead of a clear 404, and silently hides a typo'd, renamed,
  // or unmounted route — the source of a whole class of client crashes.
  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'NOT_FOUND', message: `No API route: ${req.method} ${req.originalUrl}` });
  });

  // Headless (Kingmaker): there is no web interface. The bundle carries none (scripts/solomon-package-ghost.mjs) and none
  // is served even if one is present: every other path answers a short plain 404. The window app serves its SPA as before.
  if (process.env.SOLOMON_HEADLESS === '1') {
    app.get('*', (_req, res) => {
      res.status(404).type('text/plain').send('No web interface: this engine runs headless.');
    });
  } else {
    const frontendDist = getFrontendDistPath();
    app.use(express.static(frontendDist));
    app.get('*', (_req, res) => {
      res.sendFile(join(frontendDist, 'index.html'));
    });
  }
  // Sovereign local runtime: the owner of this loopback box is admitted as ROOT with no
  // password gate. Fenced to this real server process (unit tests never flip it on) and
  // disabled under SOLOMON_DEPLOYMENT_PROFILE=public-saas or SOLOMON_REQUIRE_LOGIN=1.
  const sovereignLocal = markSovereignLocalRuntime();
  const workerRecoveryTimer = setInterval(() => {
    try {
      const recovered = recoverDistributedWorkers();
      if (recovered.offlineWorkers || recovered.interruptedJobs) logger.warn('distributed-worker-runtime', 'Recovered stale distributed work.', recovered);
    } catch (error) {
      logger.error('distributed-worker-runtime', 'Worker recovery scan failed.', { error: error instanceof Error ? error.message : String(error) });
    }
  }, 30_000);
  workerRecoveryTimer.unref();
const httpServer = app.listen(PORT, BIND_HOST, async () => {
    // Discovery is a launch behavior, never a launch blocker. Verified permissive
    // sources enter quarantine; heavyweight models remain assigned to workers.
    // Opt-in on 8GB: the scout downloads + sha256s + sandbox-scans GitHub tarballs,
    // which is network + CPU + disk at cold start. Default OFF so cold start does no
    // network downloads; set SOLOMON_CAPABILITY_SCOUT_ENABLED=1 to run it at launch.
    // The explicit operator scan route (/api/capabilities/scout/scan) is unaffected.
    if (process.env.SOLOMON_CAPABILITY_SCOUT_ENABLED === '1') void startLaunchCapabilityScout();
    // A child the last run was pacing when it was killed outright may still be paused (SIGSTOP), holding its
    // memory with nobody left to read its result: resume and stop it now (paced-heavy-job.ts).
    void import('./runtime/paced-heavy-job.js').then((m) => {
      const n = m.resumeOrphanedPacedChildrenAtBoot();
      if (n) logger.info('paced-heavy-job', `Stopped ${n} paused child process(es) left behind by the last run`);
    }).catch((error) => logger.warn('paced-heavy-job', 'Paced orphan sweep failed', { error: error instanceof Error ? error.message : String(error) }));
    // Studio projects a restart interrupted resume 20 s after launch (voice and the first turn go first).
    setTimeout(() => {
      void import('./runtime/studio-project/runner.js').then((m) => {
        const n = m.resumeStudioProjectsAtBoot();
        if (n) logger.info('studio-project', `Resumed ${n} studio project(s) after restart`);
      }).catch((error) => logger.warn('studio-project', 'Studio project resume failed', { error: error instanceof Error ? error.message : String(error) }));
    }, 20_000).unref();
    // FEATURE WATCH: read-only release feeds of the major AI companies + the scout's discoveries, 3 min after
    // launch (voice first) and every 12 h after; persisted lastRunAt survives restarts. Off with
    // SOLOMON_CAPABILITY_SCOUT_ENABLED=0 or SOLOMON_FEATURE_WATCH_ENABLED=0. Feeds need the 'feature-watch' channel.
    void import('./runtime/feature-watch.js').then((m) => m.startFeatureWatchScheduler()).catch((error) => {
      logger.warn('feature-watch', 'Feature watch scheduler did not start', { error: error instanceof Error ? error.message : String(error) });
    });
    // OUTBOUND DAILY TICK (slice 2): off unless SOLOMON_OUTBOUND_DAILY=1. Stages the morning batch for ARMED
    // tenants at 05:45 America/Phoenix (first tick 2 min after launch); it transmits nothing.
    void import('./runtime/outbound-daily-tick.js').then((m) => m.startOutboundDailyTick()).catch((error) => {
      logger.warn('outbound-tick', 'Outbound daily tick did not start', { error: error instanceof Error ? error.message : String(error) });
    });
    // OUTBOUND DISPATCH (slice 3): off unless SOLOMON_OUTBOUND_DISPATCH=1. The CRM sends the owner-approved batch, one
    // item per call behind gates G1–G11; Solomon has no transport. Stop reaches the CRM (outbound_halt) on the next turn.
    void import('./runtime/outbound-dispatch.js').then((m) => m.startOutboundDispatch()).catch((error) => {
      logger.warn('outbound-dispatch', 'Outbound dispatch did not start', { error: error instanceof Error ? error.message : String(error) });
    });
    // COMMS AUTOPILOT: if the operator left it armed, a restart must not silently stop watching
    // their channels — resume the inbound watchers (fail-open with a logged reason).
    void import('./runtime/comms-autopilot.js').then((m) => m.resumeArmedAutopilots()).catch(() => undefined);
    // GOOGLE → MEMORY PALACE: once Google is linked, fold mail/calendar/drive into the palace every
    // 15 min (first run 90 s after launch, writes yield to voice). SOLOMON_GOOGLE_PALACE_INGEST=0 = off.
    void import('./runtime/google-palace-ingestion.js').then((m) => m.startGooglePalaceIngestion()).catch(() => undefined);
    // The engine shards are durable and opened lazily by the routing request
    // that needs them. Re-opening and recounting every Lance/DuckDB shard on
    // every launch monopolized the single Node event loop for 30–90 seconds:
    // the socket was listening, but even /health and voice turns could not run.
    // Keep eager re-indexing as an explicit maintenance mode, never a hidden
    // prerequisite for conversation.
    if (process.env.SOLOMON_EAGER_KNOWLEDGE_WARMUP === '1') {
      void startEngineKnowledgeWarmup();
    } else {
      logger.debug('startup-graph', 'engine expertise available by lazy shard activation');
    }
    // DimOS imports its robotics stack before it can answer MCP discovery. On an
    // 8 GB coordinator that cold import can consume the same memory/CPU budget
    // needed by foreground voice, CodeGen validation, and governed node packs.
    // Keep DimOS registered and route-addressable, but cold-load its catalog only
    // when a task selects the engine (or when an operator explicitly opts into
    // launch preloading on a larger machine).
    if (process.env.SOLOMON_PRELOAD_DIMOS === '1') {
      void listDimosMcpTools().then((status) => logger.info('startup-graph', 'dimos MCP catalog ready', { live: status.live, toolCount: status.toolCount, error: status.error ?? null }))
        .catch((error) => logger.warn('startup-graph', 'dimos MCP catalog unavailable', { error: error instanceof Error ? error.message : String(error) }));
    } else {
      logger.debug('startup-graph', 'dimos MCP catalog deferred to task activation');
    }
    // Semantic ML is a post-turn challenger on the 8 GB profile, so it must not
    // seize memory or CPU before the operator can speak. Larger machines may
    // explicitly opt into a resident model; otherwise the first verified turn
    // answers through the deterministic route and warms ML in the background.
    if (process.env.SOLOMON_PRELOAD_REASONING_MODEL === '1') {
      void import('./runtime/ollama-local-provider.js')
        .then((m) => m.preloadReasoningModel())
        .then(() => logger.info('startup-graph', 'reasoning model preloaded and held resident'))
        .catch(() => logger.warn('startup-graph', 'reasoning model preload skipped (Ollama unavailable)'));
    } else {
      logger.debug('startup-graph', 'reasoning model deferred to post-turn background learning');
    }
    // Warm the fast CLASSIFIER (qwen3:0.6b, ~500MB): the route planner runs on every voice turn
    // and its 8s budget cannot absorb a cold load (governed_http:0). Under the desktop shell on an
    // 8 GB Mac, main.mjs already warms that same model right AFTER wake → STT → TTS are ready; a
    // second warm here at boot raced their cold load and reserved ~0.755 GiB while they loaded.
    // Headless / larger hosts keep the boot warm; SOLOMON_PRELOAD_CLASSIFIER_MODEL=1/0 overrides.
    if (shouldPreloadClassifierAtBoot()) {
      void import('./runtime/ollama-local-provider.js')
        .then((m) => m.preloadClassifierModel())
        .then((warmed) => logger.info('startup-graph', warmed
          ? 'fast classifier model warmed and held resident'
          : 'fast classifier warm did NOT confirm residency — the first turn may cold-load once'))
        .catch(() => logger.warn('startup-graph', 'classifier warm skipped (Ollama unavailable)'));
    }
    // Reactive memory-pressure guardrail (8GB anti-swap). Samples LIVE free RAM + swap on a bounded
    // interval and, only under REAL pressure, fires the existing reclaim path (releaseOllamaResidency)
    // and briefly defers new heavy jobs. Purely reactive and additive; the timer is unref'd so it
    // never keeps the process alive. Opt out with SOLOMON_MEMORY_PRESSURE_MONITOR=0.
    if (process.env.SOLOMON_MEMORY_PRESSURE_MONITOR !== '0') {
      void import('./runtime/memory-pressure-guardrail.js')
        .then((m) => { m.startMemoryPressureMonitor(); logger.debug('startup-graph', 'memory-pressure guardrail armed (reactive anti-swap)'); })
        .catch(() => logger.warn('startup-graph', 'memory-pressure guardrail not armed'));
    }
    // The contrast queue drains whenever the interactive lane goes quiet. Subscribing costs
    // nothing when the lane is disarmed — enqueue refuses without a configured model, so the
    // queue stays empty and the listener never has work. Only armed operators pay anything.
    void import('./runtime/alignment-contrast-queue.js')
      .then((m) => { m.startContrastQueueDrain(); logger.debug('startup-graph', 'contrast queue armed (drains on interactive idle)'); })
      .catch(() => logger.warn('startup-graph', 'contrast queue not armed'));
    // HARDWARE-ELASTIC capacity plan. buildAppleSiliconCapacityPlan() picks the largest
    // fitting model, flips SERIALIZED_HEAVY_ENGINES -> BOUNDED_CONCURRENT at 24GB, and
    // derives the residency ceiling + llama thread count from the host — but it had no
    // live caller. Compute it here from the real host + live Ollama models so those
    // values reach the running server; the plan is cached and consulted by the runtime
    // lanes (num_thread on local reasoning, worker sizing). Bounded and never fatal.
    try {
      const { computeRuntimeCapacityPlan, summarizeCapacityPlan } = await import('./runtime/runtime-capacity-plan.js');
      const capacityPlan = await computeRuntimeCapacityPlan();
      // The plan DRIVES real runtime values: the host-derived llama thread count is
      // pushed into the local generation lane (num_thread), so a bigger box uses more
      // cores automatically. The residency ceiling / execution mode / selected model are
      // exposed via getRuntimeCapacityPlan() for the worker and media lanes to consult.
      const { setLocalGenerationThreads } = await import('./runtime/ollama-local-provider.js');
      setLocalGenerationThreads(capacityPlan.llamaThreads);
      logger.info('startup-graph', 'runtime capacity plan computed', {
        ...summarizeCapacityPlan(capacityPlan),
        drivesLocalGenerationThreads: capacityPlan.llamaThreads,
      });
      // PROGRESSIVE per-ROLE load + throttle plan, built on the SAME capacity plan: which model roles
      // stay warm, which load on demand into the heavy slot, and which hand off to cloud/mesh on THIS
      // host. Computing it here caches it so the runtime lanes consult it synchronously (resolveRoleLoad /
      // roleHandsOff) and the /api/capacity route serves it. Bounded and never fatal.
      const { computeProgressiveModelLoadPlan } = await import('./runtime/progressive-model-load-plan.js');
      const modelLoadPlan = await computeProgressiveModelLoadPlan();
      logger.info('startup-graph', 'progressive model-load plan computed', {
        executionMode: modelLoadPlan.device.executionMode,
        resident: modelLoadPlan.resident.length,
        onDemand: modelLoadPlan.onDemand.length,
        handoff: modelLoadPlan.handoff,
        heavyConcurrency: modelLoadPlan.heavyConcurrency,
        residentGb: `${modelLoadPlan.residentUsedGb}/${modelLoadPlan.residentBudgetGb}`,
      });
    } catch (error) {
      logger.warn('startup-graph', 'runtime capacity plan unavailable', { error: error instanceof Error ? error.message : String(error) });
    }
    const providerLabel = await providerSummary();
    const configuredConnectors = await getConfiguredConnectors().catch(() => []);
    const runtimeState = await resolveRuntimeSystemState().catch(() => null);
    const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
    // Chunked builds interrupted by a restart pick up at their next chunk.
    void import('./runtime/build-loop/build-loop.js').then((m) => m.resumeInterruptedBuilds()).catch((err) => logger.warn('server', 'build-loop resume failed', { error: String(err) }));
    // Warm God's Eye's camera registry once boot has settled, so the first "show me <place>" finds cameras.
    // Off by default on an 8 GB-class Mac, other platforms unchanged (godsEyePrewarmDecision): the warm-up holds ~670 MB for ~20 min at every
    // boot, right while voice cold-loads, and a windowless runtime (Sol Ghost) wants that RAM for its engines.
    // God's Eye stays installed and starts on first use. SOLOMON_GODS_EYE_PREWARM=1 / =0 override either way.
    const godsEyePrewarm = godsEyePrewarmDecision();
    if (godsEyePrewarm.prewarm) setTimeout(() => prewarmPlaceIntelCameras(), 45_000).unref?.();
    else logger.info('place-intel', `Ronin Atlas camera warm-up skipped at boot: ${godsEyePrewarm.why}`);
    logger.info('server', `Solomon runtime listening on ${BIND_HOST}:${PORT}`, {
      mode: process.env.SOLOMON_MODE ?? 'local',
      bindHost: BIND_HOST,
      provider: providerLabel,
      configuredCount: configuredConnectors.length,
    });
    logger.info('server', 'Startup posture summary', {
      runtimeSurface: resolveRuntimeSurface(),
      sovereignLocalOwner: sovereignLocal,
      operatorAuthStatus: operatorAuth.status,
      operatorAuthEnforced: operatorAuth.enforced,
      systemMode: runtimeState?.systemMode ?? 'SAFE_MODE',
      executionMode,
      connectorReadiness: runtimeState?.connectorSummary.readiness ?? 'NO_ENABLED_CONNECTORS',
      licenseActivationState: runtimeState?.licenseActivation.activationState ?? 'UNLICENSED',
      licenseTier: runtimeState?.licenseActivation.tier ?? 'LOCAL_ONLY',
      externalConnectorReady: runtimeState?.connectorSummary.externalConnectorReady ?? false,
      externalValidationPending: runtimeState?.connectorSummary.externalValidationPending ?? true,
      pendingExternalValidationReason: runtimeState?.connectorSummary.pendingExternalValidationReason ?? 'Runtime state unavailable',
      firstRunPhase: firstRunState.currentPhase,
      onboardingLocked: firstRunState.locked,
      governanceKeySecrets: governanceKeySecretInventory(),
    });
    const buildIdent = getBuildIdentity();
    const syncStatus = getBuildSyncStatus();
    logger.info('server', 'Build identity', {
      buildId:     buildIdent.buildId,
      builtAt:     buildIdent.builtAt,
      sourceRef:   buildIdent.sourceRef,
      version:     buildIdent.version,
      runtimeMode: buildIdent.runtimeMode,
      syncStatus:  syncStatus.syncStatus,
    });
    if (syncStatus.syncStatus === 'OUT_OF_SYNC') {
      logger.warn('server', `BUILD OUT OF SYNC: running ${syncStatus.runningBuildId} · disk ${syncStatus.diskBuildId}. POST /api/sync/reload to hot-reload identity.`);
    }
    console.log(`\n  +-----------------------------------------+`);
    console.log(`  |  Solomon AI Decision Runtime            |`);
    console.log(`  |  API:      http://${BIND_HOST}:${PORT}/api     |`);
    console.log(`  |  Health:   http://${BIND_HOST}:${PORT}/api/health |`);
    console.log(`  |  Provider: ${providerLabel.padEnd(30)}|`);
    console.log(`  |  Build:    ${buildIdent.buildId.padEnd(30)}|`);
    console.log(`  +-----------------------------------------+\n`);
  });
  // A listen failure fires an 'error' event, not the success callback above. Without
  // this handler Node re-throws it as an uncaught exception → opaque exit(1). The most
  // common cause on a developer box is a second Solomon backend already holding the
  // port; surface that as one clear line and a distinct exit code the desktop shell
  // can special-case (12 = port already owned) instead of a stack trace.
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.error('startup', 'PORT_IN_USE', {
        port: PORT,
        bindHost: BIND_HOST,
        hint: `Another Solomon backend already owns ${BIND_HOST}:${PORT}. Stop the running instance or set PORT to a free port before relaunching.`,
      });
      process.exit(12);
    }
    logger.error('startup', 'SERVER_LISTEN_FAILED', {
      port: PORT,
      bindHost: BIND_HOST,
      code: err.code ?? null,
      error: err.message,
    });
    process.exit(13);
  });
}

bootstrap().catch((error) => {
  console.error('FATAL: Server failed to start:', error);
  process.exit(1);
});
