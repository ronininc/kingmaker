import express from 'express';

export const northStarCompletionRouter = express.Router();

const releaseGates = ['PRIMARY_CONSTANT_AUDIT_BLOCKED unsafeCount: 5', 'DATA_LEAKAGE_PROOF_BLOCKED', 'browser-rendered PNG capture unavailable', 'package artifact / clean install proof', 'signing/notarization', 'controlled-validation readiness', 'live connector validation', 'audited execution/rollback path'];
const demoPath = ['Mission Center', 'Personal Decision Console', 'Runtime Bridge', 'Decision Twin attachments', 'Hermes transcript review', 'CodeGen app pipeline', 'Controlled command proposal', 'Release gates'];
const lanes = ['SOLOMON_OS_SHELL', 'PERSONAL_DECISION_CONSOLE', 'DECISION_TWIN_EVIDENCE', 'HERMES_VOICE_REVIEW', 'CODEGEN_APP_CREATION', 'CONTROLLED_COMMANDS', 'PROJECT_TWIN_BACK_BURNER', 'CONNECTOR_READINESS', 'RELEASE_DEMO_PACKET'].map((laneId) => ({ laneId, status: laneId === 'RELEASE_DEMO_PACKET' ? 'BLOCKED' : laneId === 'CONNECTOR_READINESS' ? 'CONFIG_HELD' : ['DECISION_TWIN_EVIDENCE', 'CODEGEN_APP_CREATION', 'CONTROLLED_COMMANDS', 'PROJECT_TWIN_BACK_BURNER'].includes(laneId) ? 'PARTIAL' : 'COMPLETE_PRIVATE_MVP', score0to10: laneId === 'RELEASE_DEMO_PACKET' ? 6.5 : 8.0, evidenceIds: laneId === 'DECISION_TWIN_EVIDENCE' ? [] : [`north-star-${laneId.toLowerCase()}`], proofScripts: ['solomon:north-star-completion-stack-proof'], blockers: laneId === 'RELEASE_DEMO_PACKET' ? releaseGates : [], nextAction: 'Keep private governed MVP loop visible; do not claim public release readiness.', publicReleaseReady: false, controlledValidationReady: false }));

function stackPayload() {
  return {
    stackId: 'north-star-aug2-private-completion-stack',
    scorecard: { privateBuildScoreTarget: 8.0, privateBuildScore0to10: 8.0, completeSolomonOsScore0to10: 6.4, summary: 'North Star completion means private governed MVP completeness, not public SaaS readiness.', publicReleaseReady: false, controlledValidationReady: false },
    lanes,
    decisionTwinPacket: { packetId: 'decision-twin-attachment-packet-north-star', attachments: [{ attachmentId: 'attachment-runtime-source-config-held', sourceType: 'PROJECT_TWIN', sourceId: 'project-twin-config-held', highlightedAnchorIds: [], sourceSummary: 'Decision Twin attachments use EvidencePacket IDs when available and show unavailable/config-held state otherwise.', status: 'EVIDENCE_UNAVAILABLE', liveRuntimeBacked: false, fixtureBacked: false, fabricatedState: false, generatedImageClaimed: false, liveConnectorClaimed: false, externalSideEffectAllowed: false, writeEnabled: false, applyEnabled: false, autoExecutionAllowed: false, auditRequired: true }], missingEvidence: ['No EvidencePacket ID available for config-held source; none fabricated.'], retrievalStatus: 'UNAVAILABLE', confidence: 0.52 },
    hermesReview: { status: 'EDIT_REQUIRED', transcriptEditable: true, transcriptReviewRequired: true, rawAudioStored: false, rawTranscriptStoredByDefault: false, governedRoute: 'ChatConsole.handleSend', autoExecutionAllowed: false, hiddenInternetAllowed: false, providerTokenRequired: false, confirmationRequired: true, auditRequired: true },
    codegenPipeline: { stage: 'PR_CHECKLIST_READY', appName: 'Create a governed Solomon mini-app', autoCommitAllowed: false, autoPushAllowed: false, shellAutoRunAllowed: false, externalSideEffectAllowed: false, confirmationRequired: true, auditRequired: true, providerTokenRequired: false, hiddenInternetAllowed: false },
    controlledCommandProposals: [{ commandId: 'proposal-git-status', status: 'DRY_RUN_READY', executionAllowed: false, autoExecutionAllowed: false, confirmationRequired: false, auditRequired: true }, { commandId: 'blocked-rm-rf', status: 'BLOCKED_DANGEROUS', executionAllowed: false, autoExecutionAllowed: false, confirmationRequired: true, auditRequired: true }],
    projectTwinBackBurnerSummary: 'Project Twin / Back Burner runtime summaries are visible when available and otherwise config-held; no idle work is started.',
    connectorReadinessSummary: 'Connector readiness reports read-only/config-held status and does not imply writes.',
    releaseDemoPacketSummary: 'Release gates are visible; blocked gates are not hidden or rebranded as complete.',
    releaseGates,
    demoPath,
  };
}

northStarCompletionRouter.get('/stack', (_req, res) => res.json({ ok: true, data: stackPayload() }));
northStarCompletionRouter.get('/release-gates', (_req, res) => res.json({ ok: true, data: { gates: releaseGates, publicReleaseReady: false, controlledValidationReady: false } }));
northStarCompletionRouter.get('/demo-packet', (_req, res) => res.json({ ok: true, data: { demoPath, summary: 'Private North Star demo packet only; no public release readiness claim.', sendSMS: false, sendGmail: false, autoExecutionAllowed: false } }));
