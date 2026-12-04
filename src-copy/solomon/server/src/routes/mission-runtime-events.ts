import { execFile } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns/promises';
import express from 'express';
import { captureEvidenceScreenshot, classifyEvidenceScreenshotUrlSafety, isPrivateResolvedAddress, type EvidenceScreenshotMetadata } from '../runtime/evidence-screenshot-capture.js';
import { produceTitanMediaArtifact, titanOpenSourceCapabilityReport, TITAN_PRODUCIBLE_MEDIA_KINDS, TITAN_UNSUPPORTED_MEDIA_KINDS } from '../runtime/titan-media-production.js';
import { assertInternetAllowed } from '../runtime/internet-governance.js';
import { getMissionRuntimeSessionStore, type MissionRuntimeSessionSnapshot } from '../runtime/mission-runtime-session-store.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { applyLiveDirection, armLiveTaskAbortSignal, createLiveTaskControl, getLiveTaskControl, markLiveTaskCheckpoint, releaseLiveTaskAbortSignal, type LiveDirectionAction } from '../runtime/live-task-control.js';
export const missionRuntimeEventsRouter = express.Router();
missionRuntimeEventsRouter.use(express.json({ limit: '1mb' }));
missionRuntimeEventsRouter.use((req, res, next) => {
  try {
    res.locals.missionTenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody:true,
      includeQuery:true,
      guestTenantId:LOCAL_PRIMARY_TENANT,
    });
    next();
  } catch (error) {
    sendTenantAccessDenied(res, error);
  }
});
const phases = ['idle','understanding_goal','transcript_review','routing','researching','teaching','planning','creating_twin','creating_build_tree','activating_node','generating','simulating','testing','waiting_for_approval','executing_confirmed_action','explaining_result','degraded','blocked','complete','failed'];
const nodeStates = ['hidden','available','queued','active','narrating','waiting_for_operator','permission_required','proof_required','degraded','blocked','complete','failed'];
const eventTypes = ['voice_command_received','typed_command_received','transcript_review_required','intent_classified','node_selected','native_retrieval_started','source_attached','source_render_capture_created','evidence_packet_created','evidence_region_highlighted','teaching_summary_ready','spoken_narration_started','spoken_narration_completed','plan_created','project_twin_created','digital_twin_created','build_tree_created','node_activated','visual_state_updated','code_proposal_created','game_workspace_prepared','fabrication_workspace_prepared','simulation_failed','refactor_proposed','simulation_passed','test_started','test_failed','test_passed','operator_permission_requested','terminal_command_proposed','connector_write_proposed','deployment_approval_required','deployment_started','deployment_complete','hardware_capability_assessed','degraded_mode_selected','explanation_ready','audit_record_created','stt_recovery_required','voice_barge_in_received','voice_recovery_recorded','godot_capability_assessed','twin_render_requested','twin_render_validated','twin_render_queued','twin_render_started','twin_scene_loaded','twin_object_rendered','evidence_overlay_rendered','bounded_simulation_started','bounded_simulation_completed','render_capture_created','render_artifact_verified','render_artifact_attached','twin_render_degraded','twin_render_blocked','twin_render_failed','twin_render_completed','media_export_requested','media_export_started','media_export_completed','media_export_failed'];
const visualStateTypes = ['clean_idle','voice_command_dock','transcript_review_panel','evidence_wall','source_render_capture','evidence_card_stack','highlighted_evidence_region','app_twin_preview','build_tree_progress','codegen_live_build','game_engine_workspace','titan_scene_preview','cad_digital_twin_workspace','fabrication_design_preview','prediction_graph','proof_gate','permission_gate','os_orchestration_panel','hardware_degradation_panel','deployment_status','narration_panel','explanation_panel'];
const truth = { readOnly:false, nativeInternetDefault:true, providerTokenRequiredForNativeInternet:false, hiddenInternetAllowed:false, noAutoExecution:false, noExternalSideEffects:false, connectorWritesRequirePermission:false, shellExecutionRequiresPermission:false, operatorConfirmationRequired:false };
const node = (nodeId: string, state: string, category='governance', permissionRequired=false) => ({ nodeId, label: nodeId.replaceAll('_',' '), state, category, visibleWhenInactive:false, activeProducesVisualState:true, permissionRequired });
const event = (type: string, phase: string, summary: string, spokenNarration=summary) => ({ eventId:`${type}-${phase}`, type, phase, summary, spokenNarration, auditRequired:true, externalSideEffect:false });
const visual = (type: string, nodeId: string, label: string, renderPayloadKind='none', truthBoundary='Visual state is a governed preview; execution requires proof and operator confirmation.') => ({ visualStateId:`${nodeId}-${type}`, type, label, nodeId, renderPayloadKind, truthBoundary });
const evidencePacket = { packetId:'sample-evidence-packet', claim:'Sources are observations, not truth, and must be rendered with anchors before Solomon uses them.', supportingEvidence:['source-card-live-reference'], conflictingEvidence:[], assumptions:['Live retrieval must run before a real source can be trusted.'], missingInformation:['Browser-rendered capture is required for visual proof.'], confidence:'medium', sourceTraceability:[{ captureId:'source-card-live-reference', sourceKind:'webpage', renderMode:'SCREEN_GRAB_REQUIRED', evidenceAnchor:'highlightable passage/region pending runtime capture', retrievalStatus:'NOT_RUN' }] };
const idle = { stateId:'clean-idle', goal:'', currentPhase:'idle', prompt:'What are we building, deciding, or investigating?', nodes:['decision_console','voice_runtime','native_internet_retrieval','evidence_engine','project_twin','digital_twin_engine','build_tree','codegen','titan','fabrication','os_orchestration','deployment','audit'].map((id)=>node(id,'hidden')), events:[], visualStates:[visual('clean_idle','decision_console','Clean Jarvis-style idle prompt'),visual('voice_command_dock','voice_runtime','Voice command dock ready; typed input is fallback','narration')], evidencePackets:[], hardwareMode:'LOCAL_LIGHT_RUNTIME', ...truth };
const web = { ...idle, stateId:'web-app-build', goal:'Research and plan a web development project from start to finish, then build and deploy after confirmation.', currentPhase:'waiting_for_approval', prompt:'Review evidence, Build Tree, code proposal, tests, and deployment permission gate.', nodes:[node('decision_console','active','conductor'),node('voice_runtime','narrating'),node('native_internet_retrieval','active','retrieval'),node('evidence_engine','active','evidence'),node('project_twin','active','twin'),node('build_tree','active','twin'),node('codegen','active','software'),node('tests','active'),node('deployment','permission_required','orchestration',true),node('terminal','permission_required','orchestration',true),node('audit','active')], events:[event('voice_command_received','understanding_goal','Voice goal received and routed through transcript review.'),event('native_retrieval_started','researching','Native retrieval uses this machine network; provider tokens are not required.'),event('source_render_capture_created','researching','Source cards require screenshot/highlight capture before evidence is trusted.'),event('evidence_packet_created','researching','EvidencePacket created with assumptions, missing information, and traceability.'),event('build_tree_created','creating_build_tree','Program Build Tree created.'),event('code_proposal_created','generating','CodeGen prepared a proposal, not deployed software.'),event('terminal_command_proposed','waiting_for_approval','Terminal command requires explicit operator approval.'),event('deployment_approval_required','waiting_for_approval','Deployment requires proof and operator approval.')], visualStates:[visual('evidence_wall','evidence_engine','Live evidence wall with source cards','evidence'),visual('source_render_capture','evidence_engine','Browser/source capture lane','evidence'),visual('highlighted_evidence_region','evidence_engine','Highlightable passage/region lane','evidence'),visual('app_twin_preview','project_twin','App Project Twin preview','build_tree'),visual('build_tree_progress','build_tree','Program Build Tree progress','build_tree'),visual('codegen_live_build','codegen','CodeGen workspace proposal','code_workspace'),visual('permission_gate','terminal','Terminal/deployment permission gate','permission'),visual('narration_panel','voice_runtime','Spoken narration transcript','narration')], evidencePackets:[evidencePacket], hardwareMode:'FULL_LOCAL_RUNTIME', ...truth };
// Local-owner website work enters execution immediately. These are graph-state
// declarations, not authority decisions; a concrete unsafe operation is still
// rejected by the action policy at execution time.
web.currentPhase = 'generating';
web.goal = 'Research, build, test, preview, revise, deploy, and verify a web project from one spoken goal.';
web.prompt = 'CodeGen is building while evidence, tests, preview, deployment, and audit update live.';
web.nodes = web.nodes.map((entry: any) => entry.nodeId === 'deployment'
  ? { ...entry, state:'queued', permissionRequired:false }
  : entry.nodeId === 'terminal'
    ? { ...entry, state:'active', permissionRequired:false }
    : { ...entry, permissionRequired:false });
web.events = web.events.filter((entry: any) => !['terminal_command_proposed','deployment_approval_required'].includes(entry.type));
web.visualStates = web.visualStates.filter((entry: any) => entry.type !== 'permission_gate');
web.visualStates.push(visual('deployment_status','deployment','Cloudflare build, deploy, and verification status','evidence'));
Object.assign(web, truth);

const investment = { ...idle, stateId:'investment', goal:'Evaluate an investment decision.', currentPhase:'explaining_result', prompt:'Review evidence, scenario graph, risk, and change-mind conditions. No financial action is taken.', nodes:[node('decision_console','active','conductor'),node('voice_runtime','narrating'),node('native_internet_retrieval','active','retrieval'),node('evidence_engine','active','evidence'),node('prediction_graphs','active'),node('truth_envelope','active'),node('audit','active')], events:[event('voice_command_received','understanding_goal','Investment question received.'),event('native_retrieval_started','researching','Native retrieval gathers current evidence; no provider token is required.'),event('evidence_packet_created','researching','EvidencePackets created before any recommendation.'),event('teaching_summary_ready','teaching','Solomon teaches risk, uncertainty, and change-mind conditions.'),event('spoken_narration_started','teaching','Narration explains why the recommendation is a proposal.'),event('explanation_ready','explaining_result','No financial action is taken.')], visualStates:[visual('evidence_wall','evidence_engine','Evidence wall','evidence'),visual('prediction_graph','prediction_graphs','Scenario/risk graph','evidence'),visual('explanation_panel','truth_envelope','Change-mind conditions','narration')], evidencePackets:[evidencePacket], hardwareMode:'LOCAL_LIGHT_RUNTIME', ...truth };
const titan = { ...idle, stateId:'titan-game', goal:'Create a first-person parkour game prototype; story deferred.', currentPhase:'simulating', prompt:'Review Game Twin, mechanics graph, simulated failure, refactor, and proof gates.', nodes:[node('decision_console','active','conductor'),node('voice_runtime','narrating'),node('titan','active','creative'),node('codegen','active','software'),node('build_tree','active','twin'),node('proof_gates','proof_required')], events:[event('voice_command_received','understanding_goal','Creative/game command received.'),event('project_twin_created','creating_twin','Game Project Twin created.'),event('build_tree_created','creating_build_tree','Game mechanics Build Tree created.'),event('game_workspace_prepared','activating_node','Game-engine-style workspace prepared as a Digital Twin preview.'),event('simulation_failed','simulating','Simulated traversal glitch/failure captured.'),event('refactor_proposed','planning','Movement/controller refactor proposed.'),event('simulation_passed','simulating','Fixed retry preview passed as simulation only.')], visualStates:[visual('game_engine_workspace','titan','Vocally commanded game workspace','game_workspace','No final game claim; no protected expression cloning.'),visual('titan_scene_preview','titan','Game Twin scene preview','game_workspace','No render complete claim without artifact.'),visual('build_tree_progress','build_tree','Mechanics/technology Build Tree','build_tree'),visual('proof_gate','proof_gates','No final game claim; proof gates required.','permission'),visual('narration_panel','voice_runtime','Spoken creative planning narration','narration')], evidencePackets:[evidencePacket], hardwareMode:'HYBRID_PROVIDER_ASSISTED', ...truth };
const fabrication = { ...idle, stateId:'fabrication-design', goal:'Design and validate a physical part.', currentPhase:'simulating', prompt:'Review CAD Digital Twin, stress failure, refactor, and manufacturing proof gate.', nodes:[node('decision_console','active','conductor'),node('voice_runtime','narrating'),node('fabrication','active','fabrication'),node('digital_twin_engine','active','twin'),node('simulation','active','fabrication'),node('proof_gates','proof_required')], events:[event('voice_command_received','understanding_goal','Fabrication command received.'),event('digital_twin_created','creating_twin','CAD-style Digital Twin created.'),event('fabrication_workspace_prepared','activating_node','Fabrication workspace prepared without machine/equipment control.'),event('simulation_failed','simulating','Stress preview simulated failure.'),event('refactor_proposed','planning','Design refactor proposed.'),event('simulation_passed','simulating','Improved preview shown as planning proof only.')], visualStates:[visual('cad_digital_twin_workspace','digital_twin_engine','CAD-style Digital Twin workspace','cad_workspace','Planning readiness is not manufacturing readiness.'),visual('fabrication_design_preview','fabrication','CAD/design Twin preview','cad_workspace','No manufacturing readiness claim without proof.'),visual('proof_gate','proof_gates','Manufacturing/equipment proof gate','permission'),visual('narration_panel','voice_runtime','Spoken fabrication narration','narration')], evidencePackets:[evidencePacket], hardwareMode:'PLANNING_ONLY', ...truth };
const registry = ['Decision Console','Voice Runtime','Native Internet Retrieval','Evidence Engine','Project Twin','Digital Twin Engine','Build Tree','CodeGen','Tests','Deployment','Terminal','OS Orchestration','Email/SMS/iMessage Connectors','Audit','Prediction Graph','Truth Envelope','Titan','Fabrication','Design Twin','Simulation','Proof Gates','Hardware Capability Profiler'];
const permissionGates = ['operator_permission_requested'];
const hardwareModes = ['FULL_LOCAL_RUNTIME','LOCAL_LIGHT_RUNTIME','HYBRID_PROVIDER_ASSISTED','TEXT_ONLY_FALLBACK','PLANNING_ONLY','CONFIG_HELD','BLOCKED'];
const terminalActions = {
  'node-version': { command: process.execPath, args: ['--version'] },
  'git-version': { command: 'git', args: ['--version'] },
  'npm-version': { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: ['--version'] },
} as const;
function runApprovedTerminalAction(actionId: keyof typeof terminalActions): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  const action = terminalActions[actionId];
  return new Promise((resolve) => {
    const child = execFile(action.command, action.args, { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 64 }, (error, stdout, stderr) => {
      const exitCode = typeof (error as NodeJS.ErrnoException | null)?.code === 'number' ? Number((error as NodeJS.ErrnoException).code) : error ? 1 : 0;
      resolve({ stdout: String(stdout).trim(), stderr: String(stderr).trim(), exitCode });
    });
    child.stdin?.end();
  });
}

function textExcerpt(input: string): string {
  return input.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2400);
}
// SSRF guard for redirected URLs. Auto-following redirects would let a public
// host that passes the initial safety check bounce us to localhost, a private
// subnet, or cloud metadata (169.254.169.254). We follow redirects MANUALLY and re-run
// classifyEvidenceScreenshotUrlSafety on every hop's resolved target before we
// ever read a body, and cap the hop count. Any unsafe hop fails closed.
const MAX_EVIDENCE_REDIRECTS = 4;
// Resolve the hostname and validate the ACTUAL address(es) it points to. The
// string check alone cannot catch a public-looking hostname whose DNS record
// resolves to localhost, a private subnet, or cloud metadata
// (169.254.169.254). We fail closed if resolution fails or ANY resolved address
// is private. (Run per hop so redirect targets are validated too.)
async function resolvedHostIsPublic(urlStr: string): Promise<boolean> {
  let hostname: string;
  try { hostname = new URL(urlStr).hostname; } catch { return false; }
  try {
    const addresses = await dnsLookup(hostname, { all: true });
    if (!addresses.length) return false;
    return addresses.every((a) => !isPrivateResolvedAddress(a.address, a.family));
  } catch {
    return false;
  }
}
// Validate a URL before handing it to the browser screenshot path. Chrome
// follows DNS + redirects itself, so — like fetchNativeEvidence — we must run
// the string classifier AND resolve the redirect chain with per-hop DNS
// validation first, then screenshot only the final validated URL. Fails closed.
async function guardScreenshotUrl(url: string): Promise<{ ok: true; finalUrl: string } | { ok: false; metadata: { screenshotStatus: 'NOT_CAPTURED'; screenshotFailureReason: string } }> {
  const safety = classifyEvidenceScreenshotUrlSafety(url);
  if (!safety.safe) return { ok: false, metadata: { screenshotStatus: 'NOT_CAPTURED', screenshotFailureReason: safety.reason ?? 'blocked' } };
  const guarded = await guardedFetchNoRedirect(url, { headers: { 'user-agent': 'SolomonMissionRuntime/1.0 governed-evidence-precheck' } });
  if (!guarded.ok) return { ok: false, metadata: { screenshotStatus: 'NOT_CAPTURED', screenshotFailureReason: guarded.reason === 'blocked' ? 'blocked_redirect_target' : guarded.reason } };
  return { ok: true, finalUrl: guarded.finalUrl };
}
async function guardedFetchNoRedirect(startUrl: string, init: RequestInit): Promise<{ ok: true; response: Response; finalUrl: string } | { ok: false; reason: string }> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_EVIDENCE_REDIRECTS; hop += 1) {
    const safety = classifyEvidenceScreenshotUrlSafety(current);
    if (!safety.safe) return { ok: false, reason: safety.reason ?? 'blocked' };
    // Validate the resolved remote address before connecting (SSRF via DNS).
    if (!(await resolvedHostIsPublic(current))) return { ok: false, reason: 'private_resolved_address' };
    const response = await fetch(current, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { ok: true, response, finalUrl: current };
      let next: string;
      try { next = new URL(location, current).toString(); } catch { return { ok: false, reason: 'blocked' }; }
      current = next;
      continue;
    }
    return { ok: true, response, finalUrl: current };
  }
  return { ok: false, reason: 'too_many_redirects' };
}
async function fetchNativeEvidence(url: string): Promise<{ status: 'RETRIEVED' | 'FAILED'; statusCode?: number; contentType?: string; excerpt?: string; failureReason?: string }> {
  const safety = classifyEvidenceScreenshotUrlSafety(url);
  if (!safety.safe) return { status: 'FAILED', failureReason: safety.reason ?? 'unsupported' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const guarded = await guardedFetchNoRedirect(url, { signal: controller.signal, headers: { 'user-agent': 'SolomonMissionRuntime/1.0 governed-evidence-fetch' } });
    if (!guarded.ok) return { status: 'FAILED', failureReason: guarded.reason === 'blocked' ? 'blocked_redirect_target' : guarded.reason };
    const response = guarded.response;
    const contentType = response.headers.get('content-type') ?? 'unknown';
    const body = await response.text();
    return { status: response.ok ? 'RETRIEVED' : 'FAILED', statusCode: response.status, contentType, excerpt: textExcerpt(body), failureReason: response.ok ? undefined : `HTTP_${response.status}` };
  } catch (error) {
    return { status: 'FAILED', failureReason: error instanceof Error ? error.name : 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}
function normalizeSearchQuery(input: string): string {
  return input.replace(/\s+/g, ' ').trim().slice(0, 240);
}
function extractDuckDuckGoLinks(html: string): Array<{ title: string; url: string; snippet: string; source: string }> {
  const results: Array<{ title: string; url: string; snippet: string; source: string }> = [];
  // Only require the result anchor (title + href); the snippet is best-effort. DDG
  // hrefs are PROTOCOL-RELATIVE redirect wrappers (//duckduckgo.com/l/?uddg=<target>),
  // so `new URL(href)` throws WITHOUT a base — the old code then left the raw "//…"
  // which failed the ^https?:// test → 0 candidates even with 10 results present.
  const linkPattern = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(linkPattern)) {
    let url = match[1].replace(/&amp;/g, '&');
    try {
      const parsed = new URL(url, 'https://html.duckduckgo.com');
      const uddg = parsed.searchParams.get('uddg');
      url = uddg ? decodeURIComponent(uddg) : parsed.toString();
    } catch { /* keep raw */ }
    const title = textExcerpt(match[2]).slice(0, 180) || 'Untitled source candidate';
    if (/^https?:\/\//i.test(url) && !results.some((r)=>r.url === url)) results.push({ title, url, snippet: '', source:'duckduckgo-html' });
    if (results.length >= 8) break;
  }
  return results;
}
async function discoverNativeSearchCandidates(query: string): Promise<{ status: 'RETRIEVED' | 'FAILED' | 'MISSING_QUERY'; query: string; providerTokenRequired: false; nativeInternetUsed: boolean; candidates: Array<{ sourceId: string; title: string; url: string; snippet: string; source: string; retrievalStatus: string }>; retrievalStatus: string; failureReason?: string; retryPlan: { required: boolean; fallback: string } }> {
  const normalized = normalizeSearchQuery(query);
  if (!normalized) return { status:'MISSING_QUERY', query:normalized, providerTokenRequired:false, nativeInternetUsed:false, candidates:[], retrievalStatus:'MISSING_QUERY', failureReason:'Search query is required.', retryPlan:{ required:true, fallback:'ask_operator_for_search_query' } };
  // Hit the FINAL host directly: duckduckgo.com/html/ 302-redirects to
  // html.duckduckgo.com/html/, and the SSRF-safe no-redirect fetch stops at the 302
  // (0 results). html.duckduckgo.com returns the parseable result__a/result__snippet.
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(normalized)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    // Same SSRF guard: a redirect off the search host must be re-validated
    // before we read the body, so search can never be bounced to an internal
    // target.
    // Browser-like headers + uncompressed: DuckDuckGo's html endpoint serves an
    // EMPTY results page to a bare bot UA / when it can't decode the response, so a
    // real Accept/Accept-Language + a browser UA + identity encoding are what make it
    // return the parseable result list from the packaged runtime.
    const guarded = await guardedFetchNoRedirect(searchUrl, { signal:controller.signal, headers:{
      'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
      'accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language':'en-US,en;q=0.9',
      'accept-encoding':'identity',
    } });
    if (!guarded.ok) return { status:'FAILED', query:normalized, providerTokenRequired:false, nativeInternetUsed:true, candidates:[], retrievalStatus:'SEARCH_BLOCKED', failureReason:guarded.reason === 'blocked' ? 'BLOCKED_REDIRECT_TARGET' : guarded.reason.toUpperCase(), retryPlan:{ required:true, fallback:'retry_native_search_or_ask_operator_for_sources' } };
    const response = guarded.response;
    const html = await response.text();
    const candidates = extractDuckDuckGoLinks(html).map((candidate, index)=>({ sourceId:`native-search-${index + 1}`, ...candidate, retrievalStatus:'CANDIDATE_DISCOVERED' }));
    try { console.error('[native-search]', JSON.stringify({ status: response.status, htmlLen: html.length, resultA: (html.match(/result__a/g) || []).length, candidates: candidates.length })); } catch { /* */ }
    return { status:response.ok && candidates.length ? 'RETRIEVED' : 'FAILED', query:normalized, providerTokenRequired:false, nativeInternetUsed:true, candidates, retrievalStatus:response.ok && candidates.length ? 'CANDIDATES_DISCOVERED' : 'NO_CANDIDATES_DISCOVERED', failureReason:response.ok && candidates.length ? undefined : `SEARCH_HTTP_${response.status}_OR_EMPTY`, retryPlan:{ required:!candidates.length, fallback:'try_alternate_query_or_operator_supplied_sources' } };
  } catch (error) {
    return { status:'FAILED', query:normalized, providerTokenRequired:false, nativeInternetUsed:true, candidates:[], retrievalStatus:'SEARCH_FAILED', failureReason:error instanceof Error ? error.name : 'unknown', retryPlan:{ required:true, fallback:'retry_native_search_or_ask_operator_for_sources' } };
  } finally {
    clearTimeout(timer);
  }
}



type MissionRuntimeSession = MissionRuntimeSessionSnapshot;
function newSessionId(): string { return `mission-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
function createMissionSession(tenantId: string, command: string): MissionRuntimeSession {
  const now = new Date().toISOString();
  const state = preview(command);
  const eventLog = [{ eventId:`session_started-${now}`, type:'voice_command_received', phase:'understanding_goal', summary:`Mission session created for: ${command}`, spokenNarration:`I heard: ${command}. I am routing this through the governed mission runtime.`, auditRequired:true, externalSideEffect:false }];
  const session = getMissionRuntimeSessionStore().create({ sessionId:newSessionId(), tenantId, createdAt:now, updatedAt:now, state, eventLog, narrationQueue:eventLog.map((entry)=>entry.spokenNarration) });
  if (command.trim()) createLiveTaskControl({ tenantId, taskId:session.sessionId, objective:command, lane:'mission' });
  return session;
}

function ingestVoiceOrTypedCommand(tenantId: string, input: { inputMode?: string; transcript?: string; rawTranscript?: string; sttStatus?: string; ttsStatus?: string }): MissionRuntimeSession {
  const now = new Date().toISOString();
  const inputMode = String(input.inputMode ?? 'voice') === 'typed' ? 'typed' : 'voice';
  const transcript = String(input.transcript ?? input.rawTranscript ?? '').trim();
  const sttStatus = transcript ? String(input.sttStatus ?? 'TRANSCRIPT_READY') : 'STT_RECOVERY_REQUIRED';
  const state = { ...idle, stateId:'voice-transcript-review', goal:transcript, currentPhase:'transcript_review', prompt:'Review or correct the transcript before Solomon routes the mission.', transcriptReview:{ inputMode, transcript, rawTranscript:String(input.rawTranscript ?? transcript), sttStatus, editable:true, reviewed:false, recoveryAvailable:true, chatFallbackUsesSameRuntime:true }, events:[event(inputMode === 'voice' ? 'voice_command_received' : 'typed_command_received','understanding_goal',`${inputMode} command captured for governed transcript review.`), event('transcript_review_required','transcript_review','Transcript review is required before mission routing.'), ...(sttStatus === 'STT_RECOVERY_REQUIRED' ? [event('stt_recovery_required','transcript_review','STT did not produce a usable transcript; typed fallback stays in the same runtime.')] : [])], visualStates:[visual('voice_command_dock','voice_runtime','Voice/typed command intake','narration'),visual('transcript_review_panel','voice_runtime','Editable transcript review before routing','narration'),visual('narration_panel','voice_runtime','Solomon narration queue','narration')], ...truth };
  const session = getMissionRuntimeSessionStore().create({ sessionId:newSessionId(), tenantId, createdAt:now, updatedAt:now, state, eventLog:state.events, narrationQueue:state.events.map((entry:any)=>entry.spokenNarration) });
  if (transcript) createLiveTaskControl({ tenantId, taskId:session.sessionId, objective:transcript, lane:'mission' });
  return session;
}
function reviewMissionTranscript(tenantId: string, sessionId: string, transcript: string): MissionRuntimeSession | null {
  if (!getLiveTaskControl(tenantId, sessionId) && transcript.trim()) createLiveTaskControl({ tenantId, taskId:sessionId, objective:transcript, lane:'mission' });
  return getMissionRuntimeSessionStore().update(tenantId, sessionId, (session) => {
  const routed = preview(transcript);
  session.state = { ...routed, goal:transcript, transcriptReview:{ ...(session.state.transcriptReview ?? {}), transcript, reviewed:true, reviewedAt:new Date().toISOString(), chatFallbackUsesSameRuntime:true } };
  for (const entry of [event('intent_classified','routing','Reviewed transcript classified and routed through the Decision Console.'), event('node_selected','routing','Only mission-required nodes are activated; inactive tools remain hidden.')]) {
    session.eventLog.push(entry);
    session.narrationQueue.push(entry.spokenNarration);
  }
  return session;
  });
}
function interruptMissionSession(tenantId: string, sessionId: string, input: { reason?: string; instruction?: string; action?: LiveDirectionAction; expectedRevision?: number }): MissionRuntimeSession | null {
  const instruction = String(input.instruction ?? input.reason ?? '').trim() || 'pause current mission';
  const control = applyLiveDirection({ tenantId, taskId:sessionId, instruction, action:input.action, expectedRevision:input.expectedRevision, appliedBy:'voice' });
  return getMissionRuntimeSessionStore().update(tenantId, sessionId, (session) => {
  const action = control.updates.at(-1)?.action ?? 'PAUSE';
  const phase = control.state === 'RUNNING' ? String(session.state.currentPhase ?? 'generating') : 'waiting_for_approval';
  const spoken = action === 'REVISE'
    ? 'I recorded that change without replacing the original goal. It will be applied at the next safe engine checkpoint.'
    : action === 'RESUME' ? 'Resuming from the preserved workspace.'
      : action === 'STOP' ? 'Stop requested. The active engine is being interrupted and its current proof remains available.'
        : 'I paused the active work and preserved the current workspace state.';
  const entry = event('voice_barge_in_received',phase,`Operator ${action.toLowerCase()} recorded at revision ${control.revision}: ${instruction}`,spoken);
  session.state = { ...session.state, currentPhase:phase, interruption:{ active:control.state !== 'RUNNING', reason:instruction, action, workspaceStatePreserved:true, resumeRequiresOperator:control.state === 'PAUSED', liveTaskControl:{ taskId:control.taskId, state:control.state, revision:control.revision, appliedRevision:control.appliedRevision, originalObjectiveDigest:control.originalObjectiveDigest, updateChainHead:control.updateChainHead } } };
  session.eventLog.push(entry);
  session.narrationQueue.push(entry.spokenNarration);
  return session;
  });
}
function recordVoiceRecovery(tenantId: string, sessionId: string, input: { sttStatus?: string; ttsStatus?: string; recoveryNote?: string }): MissionRuntimeSession | null {
  return getMissionRuntimeSessionStore().update(tenantId, sessionId, (session) => {
  const entry = event('voice_recovery_recorded','degraded',String(input.recoveryNote ?? 'Voice runtime recovery recorded.'),'Voice recovery is recorded. I can continue with typed fallback in the same mission runtime.');
  session.state = { ...session.state, voiceRecovery:{ sttStatus:String(input.sttStatus ?? 'UNKNOWN'), ttsStatus:String(input.ttsStatus ?? 'UNKNOWN'), typedFallbackAvailable:true, sameRuntime:true, dashboardStatePreserved:true } };
  session.eventLog.push(entry);
  session.narrationQueue.push(entry.spokenNarration);
  return session;
  });
}

function appendMissionEvent(tenantId: string, sessionId: string, input: { type?: string; phase?: string; summary?: string; spokenNarration?: string }): MissionRuntimeSession | null {
  return getMissionRuntimeSessionStore().update(tenantId, sessionId, (session) => {
  const summary = String(input.summary ?? 'Mission event recorded.');
  const spokenNarration = String(input.spokenNarration ?? summary);
  const eventEntry = { eventId:`${String(input.type ?? 'visual_state_updated')}-${Date.now()}`, type:String(input.type ?? 'visual_state_updated'), phase:String(input.phase ?? session.state.currentPhase ?? 'planning'), summary, spokenNarration, auditRequired:true, externalSideEffect:false };
  session.eventLog.push(eventEntry);
  session.narrationQueue.push(spokenNarration);
  return session;
  });
}


const digitalTwinObjectTypes = ['source','file','article','pdf','spreadsheet','crm_row','email','code_file','document','cad_region','media_reference','webpage'];
const anchorKinds = ['passage','row','figure','table','code_block','object_region','screenshot_region','timeline_event'];
function buildDigitalTwinObject(input: { sourceId?: string; sourceType?: string; title?: string; uri?: string; content?: string }) {
  const content = textExcerpt(String(input.content ?? ''));
  const sourceId = String(input.sourceId ?? `source-${Date.now()}`);
  const sourceType = digitalTwinObjectTypes.includes(String(input.sourceType)) ? String(input.sourceType) : 'document';
  const anchorText = content.slice(0, 320) || 'No content supplied; object is renderable but needs source material before conclusions.';
  return {
    twinObjectId:`twin-object-${sourceId}`,
    sourceId,
    sourceType,
    title:String(input.title ?? sourceId),
    uri:String(input.uri ?? ''),
    renderable:true,
    authority:'OBSERVATION_NOT_TRUTH',
    provenance:{ createdBy:'mission-runtime-events', retrievalStatus:input.uri ? 'SUPPLIED_OR_RETRIEVED_BY_CALLER' : 'LOCAL_INPUT', nativeInternetDefault:true, providerTokenRequiredForNativeInternet:false },
    highlightableRegions:[{ anchorId:`anchor-${sourceId}-0`, kind:'passage', selector:'text:0-320', text:anchorText, confidence:'medium' }],
    evidenceAnchors:[`anchor-${sourceId}-0`],
    missingInformation: content ? [] : ['Source content is missing; Solomon must retrieve, normalize, or ask for the file before relying on it.'],
    workspaceRender:{ mode:'DIGITAL_TWIN_CARD', primaryRegion:`anchor-${sourceId}-0`, collapsedUntilRequested:true }
  };
}
function synthesizeEvidencePacket(input: { claim?: string; observations?: any[]; constraints?: string[]; recommendedActions?: string[] }) {
  const observations = Array.isArray(input.observations) ? input.observations : [];
  const supporting = observations.filter((o)=>String(o?.stance ?? 'supports') === 'supports');
  const conflicting = observations.filter((o)=>String(o?.stance) === 'conflicts');
  const missingInformation = observations.length ? [] : ['No observations supplied; I cannot support this conclusion yet.'];
  if (!conflicting.length) missingInformation.push('No independent conflicting observation has been supplied yet.');
  const confidence = observations.length >= 3 && conflicting.length === 0 ? 'medium' : 'low';
  return {
    packetId:`evidence-packet-${Date.now()}`,
    claim:String(input.claim ?? 'Unspecified claim requires evidence synthesis.'),
    supportingEvidence:supporting.map((o)=>String(o.sourceId ?? o.url ?? 'supporting-observation')),
    conflictingEvidence:conflicting.map((o)=>String(o.sourceId ?? o.url ?? 'conflicting-observation')),
    assumptions:['Sources are observations, not automatically authoritative truth.'],
    missingInformation,
    confidence,
    retrievalStatus:observations.length ? 'PARTIAL_OBSERVATIONS_SUPPLIED' : 'MISSING_OBSERVATIONS',
    sourceTraceability:observations.map((o, index)=>({ captureId:String(o.sourceId ?? `observation-${index}`), sourceKind:String(o.sourceType ?? 'webpage'), renderMode:'HIGHLIGHTABLE_CARD', evidenceAnchor:String(o.anchor ?? o.excerpt ?? 'highlightable region required'), retrievalStatus:String(o.retrievalStatus ?? 'RETRIEVED') })),
    operationalConstraints:Array.isArray(input.constraints) ? input.constraints : [],
    relatedDigitalTwinObjects:observations.map((o, index)=>`twin-object-${String(o.sourceId ?? `observation-${index}`)}`),
    highlightedEvidenceAnchors:observations.map((o, index)=>String(o.anchorId ?? `anchor-${String(o.sourceId ?? `observation-${index}`)}-0`)),
    recommendedActions:Array.isArray(input.recommendedActions) ? input.recommendedActions : ['Retrieve more independent observations before acting.'],
    repairOrCapacityDecision:observations.length ? 'PROCEED_TO_OPERATOR_REVIEW' : 'DEFER_UNTIL_EVIDENCE_EXISTS'
  };
}

function buildEvidenceGraph(input: { claim?: string; evidencePacket?: any; digitalTwinObjects?: any[]; observations?: any[] }) {
  const packet = input.evidencePacket ?? synthesizeEvidencePacket({ claim: input.claim, observations: input.observations ?? [] });
  const digitalTwinObjects = Array.isArray(input.digitalTwinObjects) ? input.digitalTwinObjects : [];
  const nodes:any[] = [
    { nodeId:'claim-root', kind:'claim', label:String(packet.claim ?? input.claim ?? 'Unspecified claim'), authority:'SYNTHESIZED_NOT_SOURCE_TRUTH', confidence:packet.confidence ?? 'low' },
    ...digitalTwinObjects.map((object:any)=>({ nodeId:String(object.twinObjectId ?? `twin-${object.sourceId}`), kind:'digital_twin_object', label:String(object.title ?? object.sourceId ?? 'source'), authority:String(object.authority ?? 'OBSERVATION_NOT_TRUTH'), renderable:object.renderable === true, highlightableRegions:object.highlightableRegions ?? [] })),
    ...(packet.missingInformation ?? []).map((missing:string, index:number)=>({ nodeId:`missing-${index}`, kind:'missing_information', label:String(missing), authority:'UNKNOWN_REMAINS_UNKNOWN' })),
    ...(packet.assumptions ?? []).map((assumption:string, index:number)=>({ nodeId:`assumption-${index}`, kind:'assumption', label:String(assumption), authority:'ASSUMPTION_NOT_PROOF' })),
  ];
  const sourceEdges = (packet.sourceTraceability ?? []).map((trace:any, index:number)=>({ edgeId:`trace-${index}`, from:String(`twin-object-${trace.captureId ?? index}`), to:'claim-root', relation:(packet.conflictingEvidence ?? []).includes(trace.captureId) ? 'contradicts' : 'supports', evidenceAnchor:String(trace.evidenceAnchor ?? ''), retrievalStatus:String(trace.retrievalStatus ?? 'UNKNOWN') }));
  const missingEdges = (packet.missingInformation ?? []).map((_missing:string, index:number)=>({ edgeId:`missing-edge-${index}`, from:`missing-${index}`, to:'claim-root', relation:'blocks_confidence', evidenceAnchor:'', retrievalStatus:'MISSING_INFORMATION' }));
  const assumptionEdges = (packet.assumptions ?? []).map((_assumption:string, index:number)=>({ edgeId:`assumption-edge-${index}`, from:`assumption-${index}`, to:'claim-root', relation:'qualifies', evidenceAnchor:'', retrievalStatus:'ASSUMPTION' }));
  return {
    graphId:`evidence-graph-${Date.now()}`,
    claim:String(packet.claim ?? input.claim ?? 'Unspecified claim'),
    nodes,
    edges:[...sourceEdges, ...missingEdges, ...assumptionEdges],
    integrity:{ sourcesAreObservationsNotTruth:true, everyConclusionRequiresEvidencePacket:true, unsupportedClaimsRejected:!(packet.supportingEvidence ?? []).length, confidence:packet.confidence ?? 'low', missingInformationCount:(packet.missingInformation ?? []).length, conflictingEvidenceCount:(packet.conflictingEvidence ?? []).length },
    workspaceRender:{ mode:'COLLAPSED_EVIDENCE_GRAPH_UNTIL_REQUESTED', highlightableAnchors:packet.highlightedEvidenceAnchors ?? [], narratedSummary:`I found ${(packet.supportingEvidence ?? []).length} supporting observation(s), ${(packet.conflictingEvidence ?? []).length} conflicting observation(s), and ${(packet.missingInformation ?? []).length} missing item(s).` },
  };
}

function enforceCapacity(input: { action?: string; owner?: string; resources?: string[]; blockers?: string[]; alternatives?: string[] }) {
  const blockers = Array.isArray(input.blockers) ? input.blockers.filter(Boolean) : [];
  const resources = Array.isArray(input.resources) ? input.resources.filter(Boolean) : [];
  const owner = String(input.owner ?? '').trim();
  let decision:'proceed'|'defer'|'reroute'|'refuse' = 'proceed';
  const reasons:string[] = [];
  if (!owner) { decision = 'defer'; reasons.push('owner_required'); }
  if (blockers.length) { decision = blockers.some((b)=>/illegal|unsafe|credential|permission/i.test(String(b))) ? 'refuse' : 'reroute'; reasons.push('blockers_present'); }
  if (!resources.length) { decision = decision === 'proceed' ? 'defer' : decision; reasons.push('resources_required'); }
  return { action:String(input.action ?? 'unspecified action'), owner:owner || null, blockers, resources, alternatives:Array.isArray(input.alternatives) ? input.alternatives : [], decision, reasons, operatorConfirmationRequired:true, noAutoExecution:true, evidencePacketRequired:true };
}

async function runResearchQuestion(tenantId: string, input: { question?: string; discoverNativeCandidates?: boolean; sources?: Array<{ sourceId?: string; title?: string; url?: string; content?: string; sourceType?: string; stance?: string }> }) {
  const question = String(input.question ?? 'Unspecified research question');
  // 10 (was 6): the old cap was a SERIAL-latency limit (6 × up to 8s each). Sources
  // now retrieve concurrently, so more evidence costs one round-trip — the speed work
  // widens coverage instead of narrowing it. Every retrieval keeps the full guard
  // stack (SSRF classification, redirect guard, 8s per-fetch timeout, truthful
  // FAILED statuses) and the same excerpt policy.
  let suppliedSources = Array.isArray(input.sources) ? input.sources.slice(0, 10) : [];
  const discovery = input.discoverNativeCandidates === true ? await discoverNativeSearchCandidates(question) : null;
  if (!suppliedSources.length && discovery?.candidates.length) suppliedSources = discovery.candidates.map((candidate)=>({ sourceId:candidate.sourceId, title:candidate.title, url:candidate.url, content:candidate.snippet, sourceType:'webpage', stance:'supports' }));
  const retrievalAttempts:any[] = discovery ? [{ sourceId:'native-search', url:null, status:discovery.retrievalStatus, statusCode:null, failureReason:discovery.failureReason ?? null, fallbackRequired:discovery.retryPlan.required }] : [];
  const observations:any[] = [];
  const digitalTwinObjects:any[] = [];
  // Fetch every source CONCURRENTLY — the retrievals are independent network calls,
  // and awaiting them one at a time serialized up to 6 round-trips (measured 6-18s of
  // artificial latency). Assembly below stays sequential and index-ordered, so the
  // output is deterministic and identical to the serial version.
  const prefetched = await Promise.all(suppliedSources.map(async (source: any) => {
    if (!String(source.content ?? '') && source.url) {
      try { return await fetchNativeEvidence(String(source.url)); } catch { return { status: 'FAILED', failureReason: 'retrieval_error', excerpt: '', statusCode: null } as any; }
    }
    return null;
  }));
  for (const [index, source] of suppliedSources.entries()) {
    const sourceId = String(source.sourceId ?? `research-source-${index + 1}`);
    let content = String(source.content ?? '');
    let retrievalStatus = content ? 'LOCAL_CONTENT_SUPPLIED' : 'NOT_RUN';
    let failureReason = '';
    if (!content && source.url) {
      const retrieval = prefetched[index] as any;
      retrievalStatus = retrieval.status;
      failureReason = retrieval.failureReason ?? '';
      content = retrieval.excerpt ?? '';
      retrievalAttempts.push({ sourceId, url:source.url, status:retrieval.status, statusCode:retrieval.statusCode ?? null, failureReason:failureReason || null, fallbackRequired:retrieval.status !== 'RETRIEVED' });
    } else {
      retrievalAttempts.push({ sourceId, url:source.url ?? null, status:retrievalStatus, statusCode:null, failureReason:null, fallbackRequired:false });
    }
    const twinObject = buildDigitalTwinObject({ sourceId, sourceType:source.sourceType ?? 'webpage', title:source.title ?? sourceId, uri:source.url, content });
    digitalTwinObjects.push(twinObject);
    observations.push({ sourceId, sourceType:source.sourceType ?? 'webpage', stance:source.stance ?? 'supports', excerpt:twinObject.highlightableRegions[0]?.text ?? '', retrievalStatus, anchorId:twinObject.evidenceAnchors[0] });
  }
  if (!suppliedSources.length) retrievalAttempts.push({ sourceId:'none', status:'MISSING_SOURCES', failureReason:'No sources supplied; native search adapter must provide candidate URLs before evidence synthesis.', fallbackRequired:true });
  const failed = retrievalAttempts.filter((attempt)=>String(attempt.status).includes('FAILED') || attempt.fallbackRequired);
  const packet = synthesizeEvidencePacket({
    claim:question,
    observations,
    constraints:['Every source is an observation until corroborated.','Workspace must render source cards and highlight anchors before narration claims completion.'],
    recommendedActions:failed.length ? ['Retry failed sources or find equivalent independent observations.','Ask operator for more sources if native retrieval cannot find equivalents.'] : ['Proceed to operator review with highlighted evidence anchors.']
  });
  const graph = buildEvidenceGraph({ claim:question, evidencePacket:packet, digitalTwinObjects, observations });
  const now = new Date().toISOString();
  const state = { ...preview(question), stateId:'research-question', goal:question, currentPhase:failed.length ? 'researching' : 'teaching', evidencePackets:[packet], visualStates:[visual('evidence_wall','evidence_engine','Research evidence wall','evidence'),visual('evidence_card_stack','evidence_engine','Renderable Digital Twin source cards','evidence'),visual('highlighted_evidence_region','evidence_engine','Highlighted source anchors','evidence'),visual('narration_panel','voice_runtime','Spoken research narration queue','narration')], events:[event('native_retrieval_started','researching','Native/source retrieval started.'),event('source_attached','researching',`${digitalTwinObjects.length} source Digital Twin object(s) attached.`),event('evidence_packet_created','researching','EvidencePacket synthesized with support, conflict, missing info, confidence, and traceability.'),event('evidence_region_highlighted','teaching','Workspace can highlight exact source anchors used by the conclusion.'),event('spoken_narration_started','teaching','I am showing the evidence, conflicts, missing information, and next safe action.')] };
  const session = getMissionRuntimeSessionStore().create({ sessionId:newSessionId(), tenantId, createdAt:now, updatedAt:now, state, eventLog:state.events, narrationQueue:state.events.map((entry:any)=>entry.spokenNarration) });
  return { question, session, nativeSearchDiscovery:discovery, digitalTwinObjects, evidencePacket:packet, evidenceGraph:graph, retrievalAttempts, missingInformation:packet.missingInformation, confidence:packet.confidence, retryPlan:failed.length ? { required:true, failedSourceIds:failed.map((attempt)=>attempt.sourceId), fallback:'find_equivalent_observations_or_ask_operator' } : { required:false }, workspaceVisualState:state.visualStates };
}
const wrap = (data: unknown) => ({ ok:true, ...truth, data });
function requestTenant(req: express.Request, res: express.Response): string {
  void req;
  return String(res.locals.missionTenantId);
}
function reserveSessionApproval(req: express.Request, res: express.Response, operation: string, requestBody: unknown) {
  const tenantId = requestTenant(req, res);
  const approvalId = String(req.body?.approvalId ?? '').trim();
  const approvalEpoch = Number(req.body?.approvalEpoch);
  if (!approvalId) return { tenantId, approvalId, approvalEpoch, reservation:null, error:'APPROVAL_ID_REQUIRED' as const };
  if (!Number.isInteger(approvalEpoch) || approvalEpoch < 0) return { tenantId, approvalId, approvalEpoch, reservation:null, error:'APPROVAL_EPOCH_REQUIRED' as const };
  const requestDigest = sha256(JSON.parse(canonicalJson(requestBody ?? null)));
  const reservation = getMissionRuntimeSessionStore().reserveApproval({
    tenantId, sessionId:req.params.sessionId, approvalId, approvalEpoch, operation, requestDigest,
  });
  return { tenantId, approvalId, approvalEpoch, reservation, error:null };
}
function preview(command: string) { const q = command.toLowerCase(); if (/game|movie|music|instagram|media|unreal|scene|character/.test(q)) return titan; if (/cad|fabricat|manufactur|part|device|toolpath|material/.test(q)) return fabrication; if (/invest|strategy|risk|market|stock|decision/.test(q)) return investment; if (/code|app|program|software|website|deploy|terminal/.test(q)) return web; return { ...idle, stateId:'voice-command-preview', goal:command, currentPhase:'transcript_review', prompt:'Review transcript, then I will classify the intent and activate only required nodes.', events:[event('voice_command_received','understanding_goal','Voice command received.'),event('transcript_review_required','transcript_review','Transcript must be reviewed before mission routing.')], visualStates:[visual('transcript_review_panel','voice_runtime','Editable transcript review','narration'),visual('narration_panel','voice_runtime','Solomon narration preview','narration')], ...truth }; }
missionRuntimeEventsRouter.get('/idle', (_req,res)=>res.json(wrap(idle)));
missionRuntimeEventsRouter.get('/web-app-build', (_req,res)=>res.json(wrap(web)));
missionRuntimeEventsRouter.get('/investment', (_req,res)=>res.json(wrap(investment)));
missionRuntimeEventsRouter.get('/titan-game', (_req,res)=>res.json(wrap(titan)));
missionRuntimeEventsRouter.get('/fabrication-design', (_req,res)=>res.json(wrap(fabrication)));
missionRuntimeEventsRouter.get('/node-registry', (_req,res)=>res.json(wrap({ nodes:registry, nodeStates, eventTypes, phases, permissionGates, hardwareModes })));
missionRuntimeEventsRouter.get('/visual-state-types', (_req,res)=>res.json(wrap({ visualStateTypes })));
missionRuntimeEventsRouter.get('/runtime-contract', (_req,res)=>res.json(wrap({ doctrine:'Voice-operated, local-first Digital Twin workspace. Solomon selects only the engines required by the task, shows their evidence and uncertainty, preserves the operator objective, and requests permission before consequential external action.', permissionGates, hardwareModes, digitalTwinObjectTypes, anchorKinds, researchQuestionEndpoint:'/research-question', nativeSearchCandidatesEndpoint:'/native-search-candidates', evidenceRules:['every_source_becomes_renderable_digital_twin_object','sources_are_observations_not_truth','causal_claims_must_be_distinguished_from_correlation_or_inference','every_conclusion_requires_evidence_packet','retrieval_failures_record_missing_information_and_reduce_confidence','workspace_highlights_exact_evidence_anchor'], evidenceGraphEndpoint:'/evidence-graph/build', capacityRules:['local_engines_first','cloud_supplements_only_when_task_or_capacity_requires_it','owner_required','blockers_resources_required','proceed_defer_reroute_refuse_before_action'], sessionPersistence:{ mode:'DURABLE_SQLITE_PLUS_HASH_CHAINED_LIVE_TASK_FILES', tenantScoped:true, restartSafe:true, originalObjectiveImmutable:true, orderedRevisionDigests:true, sessionBoundApprovalsAreOneTime:true, approvalEpochRequired:true, approvalReservedBeforeExecution:true, restoredExecutionRequiresCurrentEpoch:true, concurrentProcessLeaseProven:false }, liveAdapters:{ terminalExecution:'ROOT_SESSION_BOUND_ONE_TIME_APPROVALS', nativeSearchCandidateDiscovery:'USES_MACHINE_NETWORK_WITH_PROVIDER_TOKEN_FALSE', nativeEvidenceFetch:'USES_MACHINE_NETWORK_WITH_SSRF_GUARD', browserScreenshotCapture:'USES_LOCAL_BROWSER_WHEN_AVAILABLE', osirisLiveEvidence:'PER_OPERATION_STREAM_WITH_SEPARATE_CAMERA_EVIDENCE_VIEWS', titanMediaProduction:'LOCAL_BLENDER_INTERRUPTIBLE; OPENART_MEMBERSHIP_OPTIONAL_CLOUD_SUPPLEMENT_AFTER_OAUTH', smsEmailImessageWrites:'CONFIG_HELD_CONNECTOR_PERMISSION_REQUIRED', cadManufacturing:'BUILD123D_OPENCASCADE_STEP_STL_PROVEN; FREE_FORM_MODEL_AUTHORING_REQUIRES_SUCCESSFUL_ITERATION' }, voiceRuntime:{ primaryInput:'VOICE_INGESTION', fallbackInput:'CHAT_KEYBOARD_SAME_RUNTIME', transcriptReviewRequired:true, bargeInActions:['PAUSE','REVISE','RESUME','STOP'], bargeInPreservesWorkspace:true, originalObjectivePreserved:true, sttTtsRecoveryPreservesDashboardState:true, checkpointCoverage:{ codegen:'ACTIVE_MODEL_REQUEST_ABORT_PLUS_BOUNDED_PASS_CHECKPOINTS', fabrication:'BEFORE_MODEL_AND_AFTER_KERNEL_WITH_ACTIVE_CHILD_INTERRUPT', titan:'ACTIVE_BLENDER_CHILD_INTERRUPT_AND_SUPERSEDED_ARTIFACT_GUARD', osiris:'PER_OPERATION_STREAM', generalResearch:'ACTIVE_RETRIEVAL_GRAPH_ABORT' } } })));
missionRuntimeEventsRouter.post('/preview-command', (req,res)=>res.json(wrap(preview(String(req.body?.command ?? '')))));


missionRuntimeEventsRouter.post('/voice/ingest', (req,res)=>{
  return res.json(wrap(ingestVoiceOrTypedCommand(requestTenant(req, res), req.body ?? {})));
});
missionRuntimeEventsRouter.post('/voice/:sessionId/review-transcript', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  const { tenantId, approvalId, reservation, error } = reserveSessionApproval(req, res, 'review-transcript', { transcript:req.body?.transcript });
  if (error || !reservation) return res.status(400).json({ ok:false, ...truth, error, approvalReplayPrevented:true });
  if (!reservation.allowed) return res.status(reservation.reason === 'MISSION_SESSION_NOT_FOUND' ? 404 : 409).json({ ok:false, ...truth, error:reservation.reason, approvalReplayPrevented:true });
  const session = reviewMissionTranscript(tenantId, req.params.sessionId, String(req.body?.transcript ?? ''));
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  getMissionRuntimeSessionStore().completeApproval({ tenantId, sessionId:req.params.sessionId, approvalId, status:'NO_EFFECT', result:{ missionStateUpdated:true } });
  return res.json(wrap(session));
});
missionRuntimeEventsRouter.post('/voice/:sessionId/barge-in', (req,res)=>{
  let session: MissionRuntimeSession | null;
  try {
    session = interruptMissionSession(requestTenant(req, res), req.params.sessionId, req.body ?? {});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'LIVE_TASK_DIRECTION_FAILED';
    return res.status(message === 'LIVE_TASK_STALE_REVISION' ? 409 : 400).json({ ok:false, ...truth, error:message });
  }
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  return res.json(wrap(session));
});
missionRuntimeEventsRouter.post('/voice/:sessionId/recovery', (req,res)=>{
  const session = recordVoiceRecovery(requestTenant(req, res), req.params.sessionId, req.body ?? {});
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  return res.json(wrap(session));
});

missionRuntimeEventsRouter.post('/digital-twin-object', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(buildDigitalTwinObject(req.body ?? {})));
});
missionRuntimeEventsRouter.post('/evidence-packet/synthesize', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(synthesizeEvidencePacket(req.body ?? {})));
});

missionRuntimeEventsRouter.post('/evidence-graph/build', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(buildEvidenceGraph(req.body ?? {})));
});

missionRuntimeEventsRouter.post('/capacity/enforce', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(enforceCapacity(req.body ?? {})));
});

missionRuntimeEventsRouter.post('/research-question', async (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(await runResearchQuestion(requestTenant(req, res), req.body ?? {})));
});


missionRuntimeEventsRouter.post('/native-search-candidates', async (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  const query=String(req.body?.query ?? '');
  if(query.trim()){try{assertInternetAllowed('https://html.duckduckgo.com/html/','native mission search');}catch(error){return res.status(403).json({ok:false,...truth,error:error instanceof Error?error.message:'INTERNET_DISABLED',nativeInternetUsed:false});}}
  const result = await discoverNativeSearchCandidates(query);
  return res.json(wrap({ ...result, sourcesBecomeDigitalTwinObjects:true, sourcesAreObservationsNotTruth:true, everyConclusionRequiresEvidencePacket:true }));
});

missionRuntimeEventsRouter.post('/native-fetch-evidence', async (req,res)=>{
  const url = String(req.body?.url ?? '');
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  try{assertInternetAllowed(url,'native mission evidence fetch');}catch(error){return res.status(403).json({ok:false,...truth,error:error instanceof Error?error.message:'INTERNET_DISABLED',nativeInternetUsed:false});}
  const retrieval = await fetchNativeEvidence(url);
  let screenshotMetadata: EvidenceScreenshotMetadata | { screenshotStatus: string; screenshotFailureReason: string } = { screenshotStatus:'NOT_CAPTURED', screenshotFailureReason:'capture disabled' };
  if (req.body?.captureScreenshot === true) {
    const guard = await guardScreenshotUrl(url);
    screenshotMetadata = guard.ok
      ? await captureEvidenceScreenshot(guard.finalUrl, { tenantId:String(req.body?.tenantId ?? 'mission-runtime'), proofId:String(req.body?.proofId ?? 'mission-runtime-native-fetch') })
      : guard.metadata;
  }
  return res.json(wrap({ url, nativeInternetAttempted:true, nativeInternetUsed:retrieval.status==='RETRIEVED', providerTokenRequired:false, retrieval, evidencePacket:{ packetId:`native-fetch-${Date.now()}`, claim:'Native retrieved source is an observation, not automatic truth.', supportingEvidence:retrieval.status === 'RETRIEVED' ? [url] : [], conflictingEvidence:[], assumptions:['Single-source retrieval is insufficient for high-confidence conclusions.'], missingInformation:retrieval.status === 'RETRIEVED' ? [] : ['Source retrieval failed; equivalent observations or retries are required.'], confidence:retrieval.status === 'RETRIEVED' ? 'medium' : 'low', sourceTraceability:[{ captureId:'native-fetch-source', sourceKind:'webpage', renderMode:screenshotMetadata.screenshotStatus === 'CAPTURED' ? 'HIGHLIGHTABLE_CARD' : 'TEXT_ONLY_FALLBACK', evidenceAnchor:retrieval.excerpt?.slice(0, 240) ?? 'retrieval failed', retrievalStatus:retrieval.status }] }, screenshotMetadata }));
});
missionRuntimeEventsRouter.post('/capture-evidence-screenshot', async (req,res)=>{
  const url = String(req.body?.url ?? '');
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  try{assertInternetAllowed(url,'native mission screenshot capture');}catch(error){return res.status(403).json({ok:false,...truth,error:error instanceof Error?error.message:'INTERNET_DISABLED',nativeInternetUsed:false});}
  const guard = await guardScreenshotUrl(url);
  const metadata = guard.ok
    ? await captureEvidenceScreenshot(guard.finalUrl, { tenantId:String(req.body?.tenantId ?? 'mission-runtime'), proofId:String(req.body?.proofId ?? 'mission-runtime-evidence') })
    : guard.metadata;
  return res.json(wrap({ url, metadata, liveBrowserScreenshotCaptureAttempted:guard.ok, evidencePacketRequired:true }));
});
// Titan's only real artifact producer. The media_export_* event types existed in
// the vocabulary above with nothing emitting them; this is what emits them, and
// the completed/failed split is driven by the verified on-disk result rather
// than by the fact that a request was accepted.
missionRuntimeEventsRouter.post('/titan/produce-media', async (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  const requestedKind = String(req.body?.mediaKind ?? '');
  const tenantId = requestTenant(req, res);
  const liveTaskId = String(req.body?.liveTaskId ?? req.body?.sessionId ?? '').trim();
  const objective = String(req.body?.objective ?? req.body?.scene?.logline ?? req.body?.scene?.title ?? `Produce ${requestedKind}`).trim();
  const live = liveTaskId ? (getLiveTaskControl(tenantId, liveTaskId) ?? createLiveTaskControl({ tenantId, taskId:liveTaskId, objective, lane:'titan' })) : null;
  const startRevision = live?.revision ?? 0;
  const signal = live ? armLiveTaskAbortSignal(tenantId, live.taskId) : undefined;
  if (live) markLiveTaskCheckpoint({ tenantId, taskId:live.taskId, lane:'titan', stage:'renderer-started', appliedRevision:startRevision, state:'RUNNING' });
  let production;
  try {
    production = await produceTitanMediaArtifact({ mediaKind:requestedKind, scene:req.body?.scene ?? {}, sourceUrl:req.body?.sourceUrl, tenantId, proofId:req.body?.proofId, width:req.body?.width, height:req.body?.height, frames:req.body?.frames, timeoutMs:req.body?.timeoutMs, signal });
  } finally {
    if (live && signal) releaseLiveTaskAbortSignal(tenantId, live.taskId, signal);
  }
  const latest = live ? getLiveTaskControl(tenantId, live.taskId) : null;
  const superseded = Boolean(latest && latest.revision > startRevision);
  if (latest) markLiveTaskCheckpoint({ tenantId, taskId:latest.taskId, lane:'titan', stage:superseded ? 'candidate superseded by operator revision' : production.productionStatus === 'PRODUCED' ? 'artifact verified' : 'renderer incomplete', appliedRevision:startRevision, state:superseded ? 'REVISION_PENDING' : production.productionStatus === 'PRODUCED' ? 'COMPLETED' : latest.state });
  const events = [
    event('media_export_requested','activating_node',`Titan media production requested: ${requestedKind || 'unspecified'}.`),
    production.productionStatus === 'PRODUCED' && !superseded
      ? event('media_export_completed','complete',`Titan produced a verified ${production.artifact?.format} artifact of ${production.artifact?.fileSizeBytes} bytes.`,'I rendered a real local artifact and attached its measured evidence.')
      : event('media_export_failed','degraded',superseded ? 'Titan candidate was superseded by a newer operator revision and was not marked final.' : `Titan did not produce media: ${production.failureReason ?? production.productionStatus}`,superseded ? 'Your update arrived before completion. I kept the candidate as evidence and will render the revised direction next.' : `I could not produce that. ${production.failureReason ?? ''}`),
  ];
  return res.json(wrap({ ...production, events, artifactProduced:production.productionStatus === 'PRODUCED' && !superseded, supersededByRevision:superseded ? latest?.revision : null, operatorConfirmationRequired:true }));
});
missionRuntimeEventsRouter.get('/titan/media-capabilities', (_req,res)=>res.json(wrap({ producibleMediaKinds:TITAN_PRODUCIBLE_MEDIA_KINDS, unsupportedMediaKinds:TITAN_UNSUPPORTED_MEDIA_KINDS, openSourceAdapters:titanOpenSourceCapabilityReport(), produceEndpoint:'/titan/produce-media', mockArtifactsNeverReturned:true })));
missionRuntimeEventsRouter.post('/terminal/execute', authSessionMiddleware, requireRoles(['ROOT']), async (req,res)=>{
  const actionId = String(req.body?.actionId ?? '') as keyof typeof terminalActions;
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  const permissionToken = String(req.body?.permissionToken ?? '');
  if (!operatorConfirmed || permissionToken !== 'LOCAL_OPERATOR_APPROVED') return res.status(403).json({ ok:false, ...truth, error:'OPERATOR_PERMISSION_REQUIRED' });
  if (!(actionId in terminalActions)) return res.status(400).json({ ok:false, ...truth, error:'TERMINAL_ACTION_NOT_ALLOWLISTED' });
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const approvalId = String(req.body?.approvalId ?? '').trim();
  const approvalEpoch = Number(req.body?.approvalEpoch);
  const tenantId = requestTenant(req, res);
  if (!sessionId || !approvalId || !Number.isInteger(approvalEpoch) || approvalEpoch < 0) return res.status(400).json({ ok:false, ...truth, error:'SESSION_APPROVAL_ID_AND_EPOCH_REQUIRED', approvalReplayPrevented:true });
  const reservation = getMissionRuntimeSessionStore().reserveApproval({
    tenantId, sessionId, approvalId, approvalEpoch, operation:`terminal:${actionId}`,
    requestDigest:sha256({ actionId, permissionToken:'PRESENT' }),
  });
  if (!reservation.allowed) return res.status(reservation.reason === 'MISSION_SESSION_NOT_FOUND' ? 404 : 409).json({ ok:false, ...truth, error:reservation.reason, approvalReplayPrevented:true, priorStatus:reservation.priorStatus ?? null });
  const result = await runApprovedTerminalAction(actionId);
  getMissionRuntimeSessionStore().completeApproval({
    tenantId, sessionId, approvalId, status:result.exitCode === 0 ? 'COMPLETED' : 'FAILED', result,
  });
  return res.json(wrap({ actionId, executed:true, shell:false, result, auditRequired:true }));
});

missionRuntimeEventsRouter.post('/sessions', (req,res)=>{
  const command = String(req.body?.command ?? '');
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  return res.json(wrap(createMissionSession(requestTenant(req, res), command)));
});
missionRuntimeEventsRouter.get('/sessions/:sessionId', (req,res)=>{
  const session = getMissionRuntimeSessionStore().get(requestTenant(req, res), req.params.sessionId);
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  return res.json(wrap(session));
});
missionRuntimeEventsRouter.post('/sessions/:sessionId/events', (req,res)=>{
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  if (!operatorConfirmed) return res.status(400).json({ ok:false, ...truth, error:'OPERATOR_CONFIRMATION_REQUIRED' });
  const { tenantId, approvalId, reservation, error } = reserveSessionApproval(req, res, 'append-event', {
    type:req.body?.type, phase:req.body?.phase, summary:req.body?.summary, spokenNarration:req.body?.spokenNarration,
  });
  if (error || !reservation) return res.status(400).json({ ok:false, ...truth, error, approvalReplayPrevented:true });
  if (!reservation.allowed) return res.status(reservation.reason === 'MISSION_SESSION_NOT_FOUND' ? 404 : 409).json({ ok:false, ...truth, error:reservation.reason, approvalReplayPrevented:true });
  const session = appendMissionEvent(tenantId, req.params.sessionId, req.body ?? {});
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  getMissionRuntimeSessionStore().completeApproval({ tenantId, sessionId:req.params.sessionId, approvalId, status:'NO_EFFECT', result:{ eventRecorded:true } });
  return res.json(wrap(session));
});
// Delta stream. The old handler serialized the ENTIRE session snapshot (state +
// full eventLog + narrationQueue) on EVERY connection — a full re-snapshot per
// poll, so payload grew unbounded with the event history. This reuses the
// snapshot-then-cursor pattern from routes/runtime.ts (workspace-stream): a
// client with no cursor gets ONE full snapshot carrying the current cursor; a
// reconnecting client passes `?after=<cursor>` and receives ONLY the events it
// has not seen (deltas), never the whole snapshot again. Same data, smaller
// payload — a bound that lowers bytes/memory without dropping any event.
missionRuntimeEventsRouter.get('/sessions/:sessionId/stream', (req,res)=>{
  const session = getMissionRuntimeSessionStore().get(requestTenant(req, res), req.params.sessionId);
  if (!session) return res.status(404).json({ ok:false, ...truth, error:'MISSION_SESSION_NOT_FOUND' });
  res.setHeader('content-type', 'text/event-stream');
  res.setHeader('cache-control', 'no-cache');
  const eventLog = Array.isArray(session.eventLog) ? session.eventLog : [];
  const rawAfter = Number(req.query.after);
  const hasCursor = Number.isInteger(rawAfter) && rawAfter >= 0;
  if (!hasCursor) {
    // Initial connection — one full snapshot, tagged with the cursor to resume from.
    res.write(`event: mission-state
data: ${JSON.stringify({ ok:true, ...truth, data:session, cursor:eventLog.length })}

`);
  } else {
    // Reconnect — emit ONLY events after the cursor. No full re-snapshot.
    const from = Math.min(rawAfter, eventLog.length);
    for (let i = from; i < eventLog.length; i += 1) {
      res.write(`event: mission-event
data: ${JSON.stringify({ ok:true, ...truth, index:i, cursor:i + 1, event:eventLog[i] })}

`);
    }
    // A tiny terminal cursor marker so the client knows where it now is.
    res.write(`event: mission-cursor
data: ${JSON.stringify({ ok:true, cursor:eventLog.length, delivered:Math.max(0, eventLog.length - from) })}

`);
  }
  res.end();
});
