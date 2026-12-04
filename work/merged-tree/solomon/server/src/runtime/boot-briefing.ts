import { listSessionHistory } from '../storage/session-history.js';
import { listFilesForTenant } from '../storage/file-catalog.js';
import { getConnectivityStatus } from './internet-governance.js';
import { getOllamaLocalProviderStatus } from './ollama-local-provider.js';
import { detectKnowledgeConflicts, normalizeKnowledgeSources } from './knowledge-engine.js';
import { getCrmCoreSnapshot } from './crm-core.js';
import { normalizeTenantId } from './tenant-context.js';

export interface SolomonBootBriefing {
  greeting: string;
  previousVerifiedWork: Array<{
    sessionId: string;
    title: string;
    timestamp: string;
    capabilityClass: string;
    auditEventId: string | null;
  }>;
  activeProjects: string[];
  likelyNextSteps: string[];
  healthReportSimple: string;
  blockingWarnings: string[];
  // Subset of blockingWarnings that represents a GENUINE hard failure gating safe
  // operation. Benign/expected cold-boot states (offline gateway, warming local AI,
  // no prior sessions, advisory knowledge conflicts) stay out, so this is legitimately
  // empty on a normal cold boot. Consumers drive spoken "needs attention" health off
  // this field; the dashboard still renders the full blockingWarnings list.
  hardBlockingWarnings: string[];
  memoryUsed: boolean;
  internetUsed: boolean;
  sourceProofIds: string[];
  localAiStatus: string;
  recentUploads: Array<{
    id: string;
    filename: string;
    ingestionStatus: string;
    uploadedAt: string;
    parseNotes: string | null;
  }>;
  unresolvedRisks: string[];
  internetImpairments: string[];
  pendingCrmTasks: string[];
  knowledgeDisclosure: {
    sourceCount: number;
    staleWarnings: string[];
    conflictWarnings: string[];
  };
  finalPrompt: string;
}

export async function buildBootBriefing(params: {
  tenantId: string;
  userId: string;
}): Promise<SolomonBootBriefing> {
  const tenantId = normalizeTenantId(params.tenantId);
  const userId = params.userId || 'guest-customer';
  const recent = listSessionHistory({ tenantId, userId, limit: 5 });
  const connectivity = getConnectivityStatus();
  const ollama = await getOllamaLocalProviderStatus();
  const sourceProofIds = connectivity.gatewayProofId ? [connectivity.gatewayProofId] : [];
  const recentUploads = listFilesForTenant(tenantId, 5).map((file) => ({
    id: file.id,
    filename: file.filename,
    ingestionStatus: file.ingestionStatus,
    uploadedAt: file.uploadedAt,
    parseNotes: file.parseNotes,
  }));
  const knowledgeSources = normalizeKnowledgeSources({ tenantId, limit: 25, includeMemory: true });
  const staleWarnings = [
    ...new Set(knowledgeSources.map((source) => source.staleWarning).filter((warning): warning is string => Boolean(warning))),
  ];
  const conflictWarnings = detectKnowledgeConflicts(knowledgeSources);
  const crmSnapshot = getCrmCoreSnapshot(tenantId);
  const pendingCrmTasks = crmSnapshot.activeQueue.length > 0
    ? crmSnapshot.activeQueue.slice(0, 5).map((entry) => `${entry.customerName}: ${entry.status}`)
    : [];

  const previousVerifiedWork = recent
    .filter((record) => record.auditEventId || record.replayStatus === 'AVAILABLE')
    .map((record) => ({
      sessionId: record.sessionId,
      title: record.title,
      timestamp: record.timestamp,
      capabilityClass: record.capabilityClass,
      auditEventId: record.auditEventId,
    }));

  const blockingWarnings: string[] = [];
  if (!connectivity.gatewayValidated) {
    blockingWarnings.push('Internet is not validated. I will not claim online research until Ronin gateway proof exists.');
  }
  if (!ollama.ok) {
    blockingWarnings.push('Local AI is unavailable. I can still use deterministic governed rules and will disclose AI_UNAVAILABLE.');
  }
  if (recent.length === 0) {
    blockingWarnings.push('Previous work is unknown for this user. I will not pretend to remember work without a verified session.');
  }
  if (conflictWarnings.length > 0) {
    blockingWarnings.push(...conflictWarnings.slice(0, 2));
  }

  // Hard-vs-soft classification (2026-08-18): blockingWarnings above still carries the
  // full dashboard list, but only GENUINE hard failures should escalate the spoken
  // health. Every condition currently feeding blockingWarnings is SOFT, because the
  // deterministic governed lane is always available as a fallback:
  //   (a) !connectivity.gatewayValidated → frequently intentional (offline / LOCAL_ONLY); not a failure
  //   (b) !ollama.ok                      → transient cold-start warmup; deterministic fallback covers it
  //   (c) recent.length === 0             → expected-empty on first run; nothing is broken
  //   (d) conflictWarnings                → advisory knowledge disclosures, surfaced but non-blocking
  // None of these gate safe operation, so on a normal cold boot this is intentionally an
  // empty array — which is exactly what stops spoken health from claiming "needs
  // attention" on every launch. Truly-blocking conditions would be pushed here as they
  // are introduced.
  const hardBlockingWarnings: string[] = [];

  const internetImpairments = [
    !connectivity.gatewayValidated ? 'Ronin gateway is not validated for this runtime session.' : null,
    connectivity.internetActuallyUsed && !connectivity.gatewayProofId ? 'Internet was marked used without a gateway proof ID; treat online claims as blocked.' : null,
  ].filter((warning): warning is string => Boolean(warning));

  const unresolvedRisks = [
    ...blockingWarnings,
    ...staleWarnings.slice(0, 3),
    recentUploads.some((file) => file.ingestionStatus === 'FAILED') ? 'At least one recent upload failed extraction and cannot support reasoning.' : null,
  ].filter((warning): warning is string => Boolean(warning));

  return {
    greeting: 'Good to see you. I\'m awake and ready to work through the next decision cleanly.',
    previousVerifiedWork,
    activeProjects: previousVerifiedWork.slice(0, 3).map((record) => record.title),
    likelyNextSteps: previousVerifiedWork.length > 0
      ? [
          'Continue the most recent verified decision.',
          'Open History if you want the audit-linked record first.',
          'Start a new decision if the old context is no longer relevant.',
        ]
      : [
          'Start with the business decision or project you want handled.',
          'Upload context only if you want me to use it.',
          'Turn on internet only when you want governed Ronin gateway acquisition.',
        ],
    // TERSE by operator mandate (2026-08-07, refined 2026-08-08): on launch say ONLY
    // "All systems go" when healthy, or ONLY what is broken — never a rundown of what works.
    healthReportSimple: blockingWarnings.length === 0
      ? 'All systems go.'
      : 'Some systems need attention — check the dashboard.',
    blockingWarnings,
    hardBlockingWarnings,
    memoryUsed: previousVerifiedWork.length > 0,
    internetUsed: connectivity.internetActuallyUsed,
    sourceProofIds,
    localAiStatus: ollama.ok ? `LOCAL_OLLAMA_READY:${ollama.selectedModel ?? 'auto'}` : 'AI_UNAVAILABLE_DETERMINISTIC_FALLBACK',
    recentUploads,
    unresolvedRisks: [...new Set(unresolvedRisks)],
    internetImpairments,
    pendingCrmTasks,
    knowledgeDisclosure: {
      sourceCount: knowledgeSources.length,
      staleWarnings,
      conflictWarnings,
    },
    finalPrompt: 'What are we working on today?',
  };
}
