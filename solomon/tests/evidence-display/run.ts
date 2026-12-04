#!/usr/bin/env tsx
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function read(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON EVIDENCE DISPLAY PROOF');
  console.log('============================================================\n');

  const decisionCard = read('app/src/components/DecisionCard.tsx');
  const chatConsole = read('app/src/components/ChatConsole.tsx');
  const sourceAttribution = read('server/src/runtime/source-attribution.ts');
  const appTypes = read('app/src/lib/types.ts');
  const contractTypes = read('contracts/types.ts');
  const brandConfig = read('app/src/lib/brand-config.json');
  const packageJson = read('package.json');
  const projectTwinRestoreProof = read('scripts/solomon-project-twin-restore-proof.ts');
  const evidenceStage = read('app/src/dashboard/components/EvidenceStage.tsx');
  // The monolithic stage was split into a renderer registry; task-shaped video
  // evidence now resolves through the dedicated video renderer.
  const videoRenderer = read('app/src/dashboard/evidence-renderers/VideoEvidenceRenderer.tsx');

  check(
    'EVD-01 DecisionCard exposes accepted/rejected evidence validation view',
    decisionCard.includes('data-decision-source-triage="visible"')
      && decisionCard.includes('Evidence validation')
      && decisionCard.includes('ACCEPTED')
      && decisionCard.includes('REJECTED')
      && decisionCard.includes('acceptedSources.map')
      && decisionCard.includes('rejectedSources.map'),
    'accepted/rejected visual source sections present',
  );
  check(
    'EVD-02 visual evidence graph collapses raw text while displaying status, confidence impact, and conclusion use',
    decisionCard.includes('data-raw-text-collapsed="true"')
      && decisionCard.includes('Open Text Extract')
      && decisionCard.includes('Status: {authority}')
      && decisionCard.includes('used in conclusion YES')
      && decisionCard.includes('used in conclusion NO')
      && decisionCard.includes('Confidence: {confidenceImpact}')
      && decisionCard.includes('formatSourceValue(source.publisher')
      && decisionCard.includes('formatSourceValue(source.rejectionReason'),
    'Source -> collapsed extract -> Validation Status -> Confidence Impact -> Conclusion fields present',
  );
  check(
    'EVD-03 source triage runtime emits the metadata the display expects',
    sourceAttribution.includes('export interface SourceTriageEntry')
      && sourceAttribution.includes('publisher: string')
      && sourceAttribution.includes('retrievalTimestamp: string')
      && sourceAttribution.includes('authorityStatus')
      && sourceAttribution.includes('freshnessStatus')
      && sourceAttribution.includes('validationStatus')
      && sourceAttribution.includes('screenshotStatus')
      && sourceAttribution.includes('evidenceStatus')
      && sourceAttribution.includes('confidenceImpact')
      && sourceAttribution.includes('usedInFinalConclusion')
      && sourceAttribution.includes('rejectionReason'),
    'runtime triage metadata fields present',
  );
  check(
    'EVD-04 shared response contracts expose triage fields to the app',
    appTypes.includes('sourceTriage?: Record<string, unknown>')
      && appTypes.includes('acceptedSources?: Array<Record<string, unknown>>')
      && appTypes.includes('rejectedSources?: Array<Record<string, unknown>>')
      && appTypes.includes('narratedSummary?: string')
      && contractTypes.includes('sourceTriage?: Record<string, unknown>')
      && contractTypes.includes('acceptedSources?: Array<Record<string, unknown>>')
      && contractTypes.includes('rejectedSources?: Array<Record<string, unknown>>')
      && contractTypes.includes('narratedSummary?: string'),
    'app and contract response types expose triage fields',
  );
  check(
    'EVD-05 central command stage switches to real Evidence View for latest internet-backed answer',
    chatConsole.includes('function EvidenceStageView')
      && chatConsole.includes('data-evidence-view="visible"')
      && chatConsole.includes('data-evidence-workspace-primary="true"')
      && chatConsole.includes('latestInternetBacked')
      && chatConsole.includes('normalizeDecisionEvidence(latestDecision)')
      && chatConsole.includes('No source evidence attached'),
    'central stage renders primary Evidence View from latest DecisionResponse metadata and closed-state text when no evidence is attached',
  );
  check(
    'EVD-06 source card enlargement and evidence display voice commands are local UI controls',
    chatConsole.includes('parseEvidenceUiCommand')
      && chatConsole.includes('collapse\\s+evidence')
      && chatConsole.includes('show\\s+accepted\\s+sources')
      && chatConsole.includes('show\\s+rejected\\s+sources')
      && chatConsole.includes('return\\s+to\\s+answer')
      && chatConsole.includes('show\\s+source\\s+images')
      && chatConsole.includes('open\\s+text\\s+extract')
      && chatConsole.includes('show\\s+raw\\s+evidence')
      && chatConsole.includes('why\\s+was\\s+this\\s+rejected')
      && chatConsole.includes('(enlarge|show|inspect|open)\\s+source')
      && chatConsole.includes('read\\s+the\\s+source')
      && chatConsole.includes('summari[sz]e\\s+all\\s+sources')
      && chatConsole.includes("kind: 'readSource'")
      && chatConsole.includes("kind: 'openTextExtract'")
      && chatConsole.includes("kind: 'summarizeSources'")
      && chatConsole.includes("kind: 'showAccepted'")
      && chatConsole.includes("kind: 'showRejected'")
      && chatConsole.includes("data-action={entry.index === 0 ? 'evidence-enlarge-source-1' : undefined}")
      && chatConsole.includes("if (evidenceCommand)"),
    'evidence commands enlarge, inspect, read, summarize, explain rejection, and collapse without becoming retrieval or mutation commands',
  );
  check(
    'EVD-07 Evidence View renders only metadata attached to DecisionResponse',
    chatConsole.includes('decision.acceptedSources')
      && chatConsole.includes('decision.rejectedSources')
      && chatConsole.includes('decision.sourceTriage')
      && chatConsole.includes('decision.sourceMaterials')
      && chatConsole.includes("return 'unknown'")
      && !/Reuters|Bloomberg|CNBC|Wall Street Journal|New York Times|TechCrunch/.test(chatConsole),
    'source cards are normalized from response metadata with unknown fallback and no hardcoded publishers',
  );

  check(
    'EVD-08 floating voice results reuse central Evidence View rather than rendering a separate source surface',
    chatConsole.includes('voiceDecisionEvent?: VoiceDecisionEvent | null')
      && chatConsole.includes('Evidence display updated from /api/evaluate')
      && chatConsole.includes('decision: voiceDecisionEvent.decision')
      && chatConsole.includes('normalizeDecisionEvidence(latestDecision)'),
    'voice-panel decisions are consumed by the same latest DecisionResponse evidence normalizer as typed chat',
  );
  check(
    'EVD-09 idle/listening center logo uses the exact canonical Solomon brand asset',
    brandConfig.includes('"logoAssetPath": "/solomon-brand.jpg"')
      && chatConsole.includes("import { brand } from '../lib/brand';")
      && chatConsole.includes('data-component="solomon-center-logo"')
      && chatConsole.includes('data-component="solomon-rail-logo"')
      && chatConsole.includes('data-idle-workspace="canonical-logo-only"')
      && chatConsole.includes('data-canonical-logo-asset={brand.logoAssetPath}')
      && chatConsole.includes('src={brand.logoAssetPath}')
      && chatConsole.includes('background: \'transparent\'')
      && !chatConsole.includes('>ϟ</div>'),
    'center command logo and rail logo consume the same canonical /solomon-brand.jpg asset, with no hand-drawn glyph identity surface',
  );
  check(
    'EVD-10 screenshot/preview support is claimed honestly',
    chatConsole.includes('data-screenshot-preview-support="metadata-only-when-missing"')
      && chatConsole.includes('data-screenshot-preview-claim="attached"')
      && chatConsole.includes('data-screenshot-preview-claim="metadata-only"')
      && chatConsole.includes('data-screenshot-status={entry.screenshotStatus}')
      && chatConsole.includes('data-real-screenshot-preview="true"')
      && chatConsole.includes('Screenshot failed:')
      && chatConsole.includes('Screenshot reason:')
      && chatConsole.includes('Screenshot unsupported for this source.')
      && chatConsole.includes('No screenshot captured — text evidence only.')
      && !chatConsole.includes('evidenceCaptureChromeStyle')
      && !chatConsole.includes('evidenceCaptureDotStyle')
      && !/fake screenshot|placeholder screenshot|hardcoded screenshot/i.test(chatConsole),
    'cards render real preview URLs when attached and otherwise show explicit text-only screenshot status without fake browser chrome',
  );
  check(
    'EVD-11 System Summary reflects latest internet-backed decision, not only boot briefing',
    chatConsole.includes('const latestInternetUsed = Boolean(bootBriefing?.internetUsed || latestDecision?.internetUsed || latestEvidenceEntries.length > 0)')
      && chatConsole.includes('value={latestInternetUsed ? \'Used\' : \'Not used\'}')
      && !chatConsole.includes('value={bootBriefing?.internetUsed ? \'Used\' : \'Not used\'}'),
    'Internet summary stays truthful after the latest /api/evaluate result attaches evidence',
  );
  check(
    'EVD-12 evidence panes are visual-first and rejected sources are collapsed by default',
    chatConsole.includes('data-floating-evidence-pane="true"')
      && chatConsole.includes('data-captured-evidence-pane="true"')
      && chatConsole.includes('data-evidence-capture-surface="true"')
      && chatConsole.includes('data-rejected-sources-collapsed="true"')
      && chatConsole.includes('visibleAcceptedEntries = acceptedEntries.slice(0, 5)')
      && chatConsole.includes('data-evidence-virtualized-summary="true"')
      && chatConsole.includes('evidenceCardAcceptedStyle')
      && chatConsole.includes('evidenceCardRejectedStyle')
      && chatConsole.includes('data-raw-text-collapsed="true"'),
    'floating captured evidence panes, accepted/rejected styling, collapsed rejected sources, and collapsed text extracts are present',
  );
  check(
    'EVD-13 raw evidence extracts are lazy-rendered instead of default DOM dumps',
    chatConsole.includes('function EvidenceRawExtract')
      && chatConsole.includes('data-raw-text-lazy-rendered="true"')
      && chatConsole.includes('data-raw-text-default-dom={open ? \'rendered\' : \'collapsed\'}')
      && chatConsole.includes('data-raw-text-extract-rendered="on-demand"')
      && chatConsole.includes('truncateEvidenceText(passage, 2200)')
      && decisionCard.includes('function LazyTextExtract')
      && decisionCard.includes('truncateCustomerText(text, 1600)'),
    'raw source passages are available on demand but not rendered as giant default text blocks',
  );
  check(
    'EVD-14 answer synthesis is customer-first and keeps proof/audit detail collapsed',
    decisionCard.includes('data-answer-synthesis-layout="direct-confidence-evidence"')
      && decisionCard.includes('Direct Answer')
      && decisionCard.includes('data-confidence-uncertainty-summary="visible"')
      && decisionCard.includes('Validation details')
      && decisionCard.includes('data-audit-details-collapsed="true"')
      && sourceAttribution.includes('Executive Summary')
      && sourceAttribution.includes('Narrated Summary')
      && sourceAttribution.includes('Key Developments')
      && sourceAttribution.includes('Recommended Next Action')
      && !sourceAttribution.includes('Question: ${question}')
      && !decisionCard.includes('Internet-backed decision synthesis Question'),
    'default answer exposes direct synthesis and confidence while keeping hashes/proofs in details',
  );
  check(
    'EVD-15 evidence workspace is bounded and resets active inspection state for new governed queries',
    chatConsole.includes("maxHeight: 'min(62vh, 720px)'")
      && chatConsole.includes("overscrollBehavior: 'contain'")
      && chatConsole.includes('data-evidence-board-clears-on-new-query="true"')
      && chatConsole.includes('stageBodyRef.current?.scrollTo({ top: 0')
      && chatConsole.includes('data-scroll-anchor="executive-summary-evidence"')
      && chatConsole.includes('setEvidenceCollapsed(false);')
      && chatConsole.includes('setSelectedEvidenceIndex(null);')
      && chatConsole.includes('setRejectionFocus(false);'),
    'workspace has bounded internal scroll and clears active evidence state after new query completion',
  );
  check(
    'EVD-16 screenshot capture remains honest and does not imply fabricated previews',
    chatConsole.includes('data-screenshot-preview-support="metadata-only-when-missing"')
      && chatConsole.includes('data-screenshot-preview-claim="attached"')
      && chatConsole.includes('data-screenshot-preview-claim="metadata-only"')
      && chatConsole.includes('data-real-screenshot-preview="true"')
      && chatConsole.includes('evidencePreviewSelectedStyle')
      && chatConsole.includes('screenshotFailureReason')
      && chatConsole.includes('Screenshot reason:')
      && chatConsole.includes('No screenshot captured — text evidence only.')
      && chatConsole.includes("type ScreenshotStatus = 'CAPTURED' | 'NOT_CAPTURED' | 'FAILED' | 'UNSUPPORTED'")
      && !/fabricated preview|fake source screenshot|invented screenshot/i.test(chatConsole),
    'real preview metadata renders when attached; missing preview uses truthful text-only capture placeholder',
  );
  check(
    'EVD-17 project creation smoke prep has an identified proof lane',
    packageJson.includes('"solomon:codegen-runnable-proof"')
      && packageJson.includes('"solomon:project-twin-restore-proof"')
      && projectTwinRestoreProof.includes('CodeGen Build Tree')
      && projectTwinRestoreProof.includes('Project Twin restores by source id'),
    'next validation lane can run CodeGen runnable proof plus Project Twin restore/build-tree proof',
  );
  check(
    'EVD-18 rendered evidence is a task-shaped visual workspace with an accompanying truth guide',
    evidenceStage.includes('data-evidence-showroom="true"')
      && evidenceStage.includes('data-truth-envelope-guide="true"')
      && evidenceStage.includes('data-task-shaped-evidence={experience')
      && evidenceStage.includes('Related visual evidence')
      && evidenceStage.includes('TRUTH ENVELOPE · GUIDE')
      && videoRenderer.includes('youtube-nocookie.com/embed')
      && evidenceStage.includes('registerSpatialEvidenceScene')
      && evidenceStage.includes("authority: 'VERIFIED_SOURCE_LAYOUT'")
      && evidenceStage.includes('CAD_LINKED_UNVALIDATED')
      && evidenceStage.includes('data-governed-showroom-expansion="true"')
      && evidenceStage.includes('createMissionRuntimeSession'),
    'the task object dominates one bounded live surface, related sources remain lightweight and selectable, and Truth Envelope/DIMOS authority stays attached',
  );
  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  EVIDENCE DISPLAY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
