import express from 'express';
import { getLocalSolomonEngineInstallation } from '../runtime/engine-installation.js';
import { getConnectivityStatus } from '../runtime/internet-governance.js';

const requiredLaneIds = ['FOUNDATION_REPOSITORY_INTEGRITY','SOLOMON_RUNTIME','GOVERNANCE_ENGINE','DECISION_ENGINE','TRUTH_ENVELOPES','AUDIT_LOGGING','OFFLINE_FIRST_OPERATION','PROVIDER_ABSTRACTION','DIGITAL_TWIN_ENGINE','PROJECT_TWIN_PRODUCTION','PROJECT_TWIN_PERSISTENCE_RESTORE','BUILD_TREE_RUNTIME','EVIDENCE_ATTACHMENT_WORKSPACE','SCREENSHOT_METADATA_WORKSPACE','RESEARCH_GOVERNANCE_ATTACHMENT','ACTIVITY_TIMELINE','EXPORT_SUMMARY','CONVERSATIONAL_INTERFACE_RENDERING','VOICE_TYPED_SHARED_GOVERNANCE','VOICE_RECOGNITION_STATUS','VOICE_TRANSCRIPT_REVIEW','TEXT_TO_SPEECH_STATUS','CODEGEN_CONSTRAINT_DISCOVERY','CODEGEN_PROJECT_TWIN','CODEGEN_BUILD_TREE','CODEGEN_GOVERNED_SOFTWARE_PLANNING','CODEGEN_PROOF_AND_DIFF_PATH','FABRICATION_CONSTRAINT_DISCOVERY','FABRICATION_ENGINEERING_PLANNING','FABRICATION_MANUFACTURING_PLANNING','FABRICATION_PROJECT_TWIN','FABRICATION_BUILD_TREE','CRM_GOVERNANCE','CRM_CONTEXT_MEMORY','MERCHANT_DEMONSTRATION','CLOVER_DRY_RUN_DIFF','GOOGLE_WORKSPACE_EVIDENCE_BRIDGE','SOURCE_BACKED_ANSWERS','CONTROLLED_COMMAND_PROPOSALS','ACTUAL_OPERATOR_CONTROLS','CUSTOMER_RUNTIME','DEVELOPER_RUNTIME','TITAN_RUNTIME_STATUS','KINGMAKER_RUNTIME_STATUS','PACKAGE_CLEAN_INSTALL','PACKAGE_SIGNING_INSTALLER','PUBLIC_WEBSITE_CLOUDFLARE','LIVE_INTERNET_RETRIEVAL','LIVE_VALIDATION_READINESS','DATA_LEAKAGE_PROOF','PRIMARY_CONSTANT_AUDIT','RELEASE_GATES'];
const truthBoundaries = { notAChatbot:true, governanceIsProduct:true, allLanesVisible:true, incompleteLanesLabeled:true, noUnauthorizedSideEffects:true, noUngovernedAutoExecution:true, connectorWritesRequireCapability:true, localInteractionRetentionGoverned:true, publicDistributionScopedSeparately:true, noManufacturingReadinessClaim:true };
const releaseGates = ['clean clone','dependency restore','builds','proofs','private package proof','data leakage proof','operator docs'];
const ready = (state: string) => ['BUNDLED_READY','MANAGED_RUNTIME_READY','DISTRIBUTED_RUNTIME_READY'].includes(state);
function liveLanes() {
  const installation = getLocalSolomonEngineInstallation();
  const byId = new Map(installation.engines.map((engine) => [engine.engineId, engine]));
  // This public readiness surface reports deployment posture, not a tenant's
  // entitlement. Avoid inventing or requiring a hard-coded tenant merely to
  // read the global network switch.
  const internet = getConnectivityStatus();
  const statusFor = (laneId: string) => {
    if (laneId === 'PACKAGE_SIGNING_INSTALLER' || laneId === 'PUBLIC_WEBSITE_CLOUDFLARE') return 'NOT_APPLICABLE_PRIVATE';
    if (laneId === 'TITAN_RUNTIME_STATUS') return ready(byId.get('titan.stack')?.state ?? '') && ready(byId.get('spatial.godot')?.state ?? '') && ready(byId.get('titan.blender')?.state ?? '') ? 'COMPLETE_PRIVATE_MVP' : 'REQUIRES_RUNTIME';
    if (laneId === 'KINGMAKER_RUNTIME_STATUS') return ready(byId.get('core.governance')?.state ?? '') ? 'COMPLETE_PRIVATE_MVP' : 'REQUIRES_RUNTIME';
    if (laneId === 'LIVE_INTERNET_RETRIEVAL') return internet.internetAccessEnabled ? 'COMPLETE_PRIVATE_MVP' : 'OPERATOR_DISABLED';
    if (laneId.includes('GOOGLE')) return 'CONFIG_HELD';
    if (laneId.includes('PROVIDER')) return 'RUNTIME_SCOPED';
    if (laneId.includes('VOICE') || laneId.includes('CODEGEN') || laneId.includes('FABRICATION')) return 'FUNCTIONAL';
    return 'PARTIAL';
  };
  return requiredLaneIds.map((laneId) => {
    const status = statusFor(laneId);
    return { laneId, title: laneId.replaceAll('_',' '), status, visible:true, proofScripts:['solomon:readme-scope-flagship-completion-proof','test:readme-scope-flagship-completion'], blockers: status === 'CONFIG_HELD' || status === 'REQUIRES_RUNTIME' ? ['Runtime capability or connector configuration is still required.'] : [], publicReleaseReady:false, controlledValidationReady: status === 'COMPLETE_PRIVATE_MVP', autoExecutionAllowed:false, writeEnabled:laneId === 'CLOVER_DRY_RUN_DIFF' && ready(byId.get('core.connectors')?.state ?? '') };
  });
}
const dangerousActions = ['runShellCommandFromUi','autoCommitCodeGenOutput','autoPushCodeGenOutput','claimManufacturingReadiness','markPublicSaasReady','fabricateEvidencePacket'].map((id)=>({id,enabled:false,applyEnabled:false,autoExecute:false,why:'This specific external or irreversible action still requires an implemented capability and scoped authorization.'}));
const scopedActions = ['executeGovernedConnectorProposal','applyCloverChanges','sendSmsFromRuntime','sendGmailFromRuntime','retainInteractionSessionLocally','submitAddressedVoiceQuery','runTitanStack','runKingmakerGovernance'].map((id)=>({id,enabled:true,authority:'RUNTIME_CAPABILITY_AND_SESSION_POLICY'}));
function payload(data: unknown) { return { ok:true, ...truthBoundaries, data, dangerousActions, scopedActions }; }
export const readmeScopeFlagshipRouter = express.Router();
readmeScopeFlagshipRouter.get('/status', (_req,res)=>res.json(payload({ stateId:'private-runtime-live-readiness', privateRuntime:true, publicDistributionOutOfScope:true, lanes:liveLanes(), releaseGates })));
readmeScopeFlagshipRouter.get('/lanes', (_req,res)=>res.json(payload({ lanes:liveLanes() })));
readmeScopeFlagshipRouter.get('/project-twin', (_req,res)=>res.json(payload({ twinType:'PROJECT', firstProductionTwin:true, restoreWithoutRerunningResearch:true })));
readmeScopeFlagshipRouter.get('/build-tree', (_req,res)=>res.json(payload({ branches:['requirements','constraints','architecture','dependencies','implementation','validation','testing','packaging','deployment'], governanceMetadata:true })));
readmeScopeFlagshipRouter.get('/truth-envelope', (_req,res)=>res.json(payload({ facts:[], assumptions:[], unknowns:['unknowns remain unknown'], constraints:[], confidence:0.74, authority:'README', executionState:'PROPOSAL_ONLY' })));
for (const path of ['/voice','/codegen','/fabrication','/crm','/merchant','/evidence','/runtime-profiles','/release-readiness']) readmeScopeFlagshipRouter.get(path, (_req,res)=>res.json(payload({ path, readOnly:true, noSideEffects:true })));
readmeScopeFlagshipRouter.get('/release-gates', (_req,res)=>res.json(payload({ releaseGates, publicSaasReady:false, controlledValidationReady:false })));
