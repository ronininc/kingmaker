import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { isPrivateResolvedAddress } from '../../server/src/runtime/evidence-screenshot-capture.js';
import { setInternetAccessEnabled } from '../../server/src/runtime/internet-governance.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { Server } from 'node:http';
// SSRF: a hostname that resolves to any of these must be rejected before we read
// a body, even if the URL string itself looked public. The screenshot/archivebox/
// playwright egress guards all share this predicate, so it must reject EVERY
// non-public range — not just RFC1918/loopback/link-local. The extra rows below
// (CGNAT 100.64/10, benchmark 198.18/15, TEST-NET, unspecified, multicast,
// unique-local, 6to4/IPv4-mapped/IPv4-compatible that route to a private v4,
// docs 2001:db8::/32) are the exact bypasses Codex flagged: pre-fix the
// hand-rolled classifier accepted 100.64.0.1 / 198.18.0.1 as "public".
for (const priv of [
  '127.0.0.1', '10.0.0.5', '172.16.9.9', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', '::ffff:169.254.169.254',
  '100.64.0.1',            // CGNAT
  '198.18.0.1',            // benchmark/reserved
  '198.51.100.7',          // TEST-NET-2
  '203.0.113.9',           // TEST-NET-3
  '192.0.2.5',             // TEST-NET-1
  '240.0.0.1',             // reserved (class E)
  '224.0.0.1',             // multicast
  'ff02::1',               // IPv6 multicast
  'fe80::1',               // IPv6 link-local
  '2002:7f00:0001::',      // 6to4 embedding 127.0.0.1
  '::ffff:127.0.0.1',      // IPv4-mapped loopback
  '2001:db8::1',           // IPv6 documentation
]) assert.equal(isPrivateResolvedAddress(priv), true, `expected private/non-public: ${priv}`);
// Genuinely global unicast (v4 and v6) must still be fetchable — the tightened
// classifier must not over-block real public destinations.
for (const pub of ['8.8.8.8', '1.1.1.1', '93.184.216.34']) assert.equal(isPrivateResolvedAddress(pub, 4), false, `expected public: ${pub}`);
for (const pub6 of ['2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPrivateResolvedAddress(pub6, 6), false, `expected public IPv6: ${pub6}`);
initMetaGovernanceTestRuntime('solomon-mission-runtime-events-');
let server: Server;
let base = '';
async function get(path:string){const res=await fetch(`${base}/api/mission-runtime-events${path}`); assert.equal(res.status,200); return res.json() as Promise<any>}
async function post(path:string, body:any){const res=await fetch(`${base}/api/mission-runtime-events${path}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) }); assert.equal(res.status,200); return res.json() as Promise<any>}
function assertTruth(body:any){ assert.equal(body.ok,true); assert.equal(body.readOnly,false); assert.equal(body.noExternalSideEffects,false); assert.equal(body.noAutoExecution,false); assert.equal(body.nativeInternetDefault,true); assert.equal(body.providerTokenRequiredForNativeInternet,false); assert.equal(body.hiddenInternetAllowed,false); assert.equal(body.connectorWritesRequirePermission,false); assert.equal(body.shellExecutionRequiresPermission,false); assert.equal(body.operatorConfirmationRequired,false); }
async function main(){
  await bootstrapMetaGovernanceStorage();
  const { missionRuntimeEventsRouter } = await import('../../server/src/routes/mission-runtime-events.js');
  const app=express(); app.use('/api/mission-runtime-events', missionRuntimeEventsRouter);
  server=app.listen(0); base=`http://127.0.0.1:${(server.address() as any).port}`;
  setInternetAccessEnabled({enabled:true,actor:'mission-runtime-test',reason:'exercise explicitly enabled native internet routes'});
  for (const endpoint of ['/idle','/web-app-build','/investment','/titan-game','/fabrication-design','/node-registry','/visual-state-types','/runtime-contract']) assertTruth(await get(endpoint));
  const idle=(await get('/idle')).data; assert.equal(idle.currentPhase,'idle'); assert.ok(idle.nodes.every((n:any)=>n.state==='hidden')); assert.ok(idle.visualStates.some((v:any)=>v.type==='voice_command_dock'));
  const web=(await get('/web-app-build')).data; assert.ok(web.nodes.some((n:any)=>n.nodeId==='codegen')); assert.ok(web.nodes.some((n:any)=>n.nodeId==='terminal' && n.state==='active' && !n.permissionRequired)); assert.ok(!web.events.some((e:any)=>e.type==='terminal_command_proposed')); assert.ok(web.visualStates.some((v:any)=>v.type==='source_render_capture')); assert.ok(web.visualStates.some((v:any)=>v.type==='deployment_status')); assert.ok(web.evidencePackets[0].sourceTraceability[0].renderMode==='SCREEN_GRAB_REQUIRED');
  const investment=(await get('/investment')).data; assert.ok(!investment.nodes.some((n:any)=>n.nodeId==='codegen')); assert.ok(!investment.nodes.some((n:any)=>n.nodeId==='deployment')); assert.ok(investment.events.some((e:any)=>String(e.summary).includes('No financial action')));
  const titan=(await get('/titan-game')).data; assert.ok(titan.events.some((e:any)=>e.type==='game_workspace_prepared')); assert.ok(titan.visualStates.some((v:any)=>v.type==='game_engine_workspace')); assert.ok(JSON.stringify(titan).includes('No final game claim'));
  const fabrication=(await get('/fabrication-design')).data; assert.ok(fabrication.events.some((e:any)=>e.type==='fabrication_workspace_prepared')); assert.ok(fabrication.visualStates.some((v:any)=>v.type==='cad_digital_twin_workspace')); assert.ok(JSON.stringify(fabrication).includes('No manufacturing readiness claim'));
  const visual=(await get('/visual-state-types')).data.visualStateTypes; for (const v of ['voice_command_dock','source_render_capture','evidence_card_stack','highlighted_evidence_region','build_tree_progress','game_engine_workspace','cad_digital_twin_workspace','permission_gate','os_orchestration_panel','hardware_degradation_panel','narration_panel']) assert.ok(visual.includes(v), v);
  const registry=(await get('/node-registry')).data; for (const n of ['Voice Runtime','Native Internet Retrieval','Digital Twin Engine','Terminal','OS Orchestration','Email/SMS/iMessage Connectors','Hardware Capability Profiler']) assert.ok(registry.nodes.includes(n), n); assert.deepEqual(registry.permissionGates,['operator_permission_requested']); assert.ok(registry.hardwareModes.includes('TEXT_ONLY_FALLBACK'));
  const contract=(await get('/runtime-contract')).data; assert.equal(contract.liveAdapters.terminalExecution,'ROOT_SESSION_BOUND_ONE_TIME_APPROVALS'); assert.equal(contract.sessionPersistence.approvalEpochRequired,true); assert.equal(contract.liveAdapters.browserScreenshotCapture,'USES_LOCAL_BROWSER_WHEN_AVAILABLE'); assert.equal(contract.voiceRuntime.primaryInput,'VOICE_INGESTION'); assert.equal(contract.voiceRuntime.fallbackInput,'CHAT_KEYBOARD_SAME_RUNTIME'); assert.equal(contract.voiceRuntime.transcriptReviewRequired,true); assert.equal(contract.evidenceGraphEndpoint,'/evidence-graph/build'); assert.equal(contract.liveAdapters.nativeSearchCandidateDiscovery,'USES_MACHINE_NETWORK_WITH_PROVIDER_TOKEN_FALSE'); assert.equal(contract.nativeSearchCandidatesEndpoint,'/native-search-candidates');
  const previewCode=(await post('/preview-command',{command:'code and deploy a web app'})).data; assert.equal(previewCode.stateId,'web-app-build'); assert.ok(previewCode.nodes.some((n:any)=>n.nodeId==='terminal' && !n.permissionRequired));
  const previewGame=(await post('/preview-command',{command:'make an Unreal style game prototype'})).data; assert.equal(previewGame.stateId,'titan-game');
  const previewFab=(await post('/preview-command',{command:'design a CAD part for manufacturing'})).data; assert.equal(previewFab.stateId,'fabrication-design');
  const previewUnknown=(await post('/preview-command',{command:'hello Solomon'})).data; assert.equal(previewUnknown.currentPhase,'transcript_review'); assert.ok(previewUnknown.events.some((e:any)=>e.type==='transcript_review_required'));


  const voiceIngest=(await post('/voice/ingest',{ inputMode:'voice', rawTranscript:'Build me a source-backed app', sttStatus:'TRANSCRIPT_READY' })).data; assert.ok(String(voiceIngest.sessionId).startsWith('mission-')); assert.equal(voiceIngest.state.currentPhase,'transcript_review'); assert.equal(voiceIngest.state.transcriptReview.editable,true); assert.equal(voiceIngest.state.transcriptReview.reviewed,false); assert.ok(voiceIngest.eventLog.some((e:any)=>e.type==='transcript_review_required'));
  const deniedReview=await fetch(`${base}/api/mission-runtime-events/voice/${voiceIngest.sessionId}/review-transcript`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ transcript:'code an app' }) }); assert.equal(deniedReview.status,400);
  const reviewed=(await post(`/voice/${voiceIngest.sessionId}/review-transcript`,{ transcript:'code and deploy a web app', operatorConfirmed:true, approvalId:'review-transcript-1', approvalEpoch:0 })).data; assert.equal(reviewed.state.stateId,'web-app-build'); assert.equal(reviewed.state.transcriptReview.reviewed,true); assert.ok(reviewed.eventLog.some((e:any)=>e.type==='intent_classified'));
  const interrupted=(await post(`/voice/${voiceIngest.sessionId}/barge-in`,{ reason:'pause narration' })).data; assert.equal(interrupted.state.interruption.workspaceStatePreserved,true); assert.ok(interrupted.narrationQueue.includes('I paused the active work and preserved the current workspace state.'));
  const recovery=(await post(`/voice/${voiceIngest.sessionId}/recovery`,{ sttStatus:'FAILED', ttsStatus:'RECOVERED', recoveryNote:'microphone lost' })).data; assert.equal(recovery.state.voiceRecovery.typedFallbackAvailable,true); assert.equal(recovery.state.voiceRecovery.sameRuntime,true); assert.equal(recovery.state.voiceRecovery.dashboardStatePreserved,true);

  const dtDenied=await fetch(`${base}/api/mission-runtime-events/digital-twin-object`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ sourceId:'doc1' }) }); assert.equal(dtDenied.status,400);
  const dt=(await post('/digital-twin-object',{ sourceId:'doc1', sourceType:'article', title:'Observation', content:'Solomon should highlight this exact passage for the workspace.', operatorConfirmed:true })).data; assert.equal(dt.renderable,true); assert.equal(dt.authority,'OBSERVATION_NOT_TRUTH'); assert.ok(dt.highlightableRegions[0].text.includes('Solomon should highlight'));
  const packet=(await post('/evidence-packet/synthesize',{ claim:'Solomon needs anchored evidence.', observations:[{ sourceId:'doc1', sourceType:'article', stance:'supports', excerpt:'anchored evidence', retrievalStatus:'RETRIEVED' },{ sourceId:'doc2', sourceType:'article', stance:'conflicts', excerpt:'conflict', retrievalStatus:'RETRIEVED' }], constraints:['operator confirmation'], operatorConfirmed:true })).data; assert.equal(packet.claim,'Solomon needs anchored evidence.'); assert.ok(packet.supportingEvidence.includes('doc1')); assert.ok(packet.conflictingEvidence.includes('doc2')); assert.ok(packet.highlightedEvidenceAnchors.length >= 2); assert.ok(packet.relatedDigitalTwinObjects.includes('twin-object-doc1'));
  const graphDenied=await fetch(`${base}/api/mission-runtime-events/evidence-graph/build`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ claim:'needs proof' }) }); assert.equal(graphDenied.status,400);
  const graph=(await post('/evidence-graph/build',{ claim:'Solomon needs anchored evidence.', evidencePacket:packet, digitalTwinObjects:[dt], operatorConfirmed:true })).data; assert.equal(graph.integrity.sourcesAreObservationsNotTruth,true); assert.equal(graph.integrity.everyConclusionRequiresEvidencePacket,true); assert.ok(graph.nodes.some((n:any)=>n.kind==='claim')); assert.ok(graph.nodes.some((n:any)=>n.kind==='digital_twin_object')); assert.ok(graph.edges.some((e:any)=>e.relation==='contradicts' || e.relation==='supports')); assert.equal(graph.workspaceRender.mode,'COLLAPSED_EVIDENCE_GRAPH_UNTIL_REQUESTED');
  const capacity=(await post('/capacity/enforce',{ action:'send outreach email', blockers:['missing Gmail permission'], resources:[], operatorConfirmed:true })).data; assert.equal(capacity.decision,'refuse'); assert.equal(capacity.noAutoExecution,true); assert.ok(capacity.reasons.includes('blockers_present'));


  const research=(await post('/research-question',{ question:'Should Solomon cite anchored evidence?', sources:[{ sourceId:'r1', sourceType:'article', title:'Local observation', content:'Anchored research observation supports the claim.', stance:'supports' },{ sourceId:'r2', sourceType:'article', title:'Conflict observation', content:'A conflicting observation forces lower confidence.', stance:'conflicts' }], operatorConfirmed:true })).data; assert.equal(research.question,'Should Solomon cite anchored evidence?'); assert.ok(String(research.session.sessionId).startsWith('mission-')); assert.equal(research.digitalTwinObjects.length,2); assert.ok(research.evidencePacket.supportingEvidence.includes('r1')); assert.ok(research.evidencePacket.conflictingEvidence.includes('r2')); assert.equal(research.retryPlan.required,false); assert.ok(research.evidenceGraph.nodes.length >= 1); assert.ok(research.evidenceGraph.integrity.conflictingEvidenceCount >= 1); assert.ok(research.workspaceVisualState.some((v:any)=>v.type==='highlighted_evidence_region'));
  const researchMissing=(await post('/research-question',{ question:'What is missing?', sources:[], operatorConfirmed:true })).data; assert.equal(researchMissing.retryPlan.required,true); assert.ok(researchMissing.missingInformation.length > 0);

  const deniedTerminal=await fetch(`${base}/api/mission-runtime-events/terminal/execute`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ actionId:'node-version' }) }); assert.equal(deniedTerminal.status,401);
  const unauthTerminal=await fetch(`${base}/api/mission-runtime-events/terminal/execute`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ actionId:'node-version', operatorConfirmed:true, permissionToken:'LOCAL_OPERATOR_APPROVED', sessionId:voiceIngest.sessionId, approvalId:'terminal-1', approvalEpoch:0 }) }); assert.equal(unauthTerminal.status,401);
  const searchDenied=await fetch(`${base}/api/mission-runtime-events/native-search-candidates`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ query:'Solomon evidence' }) }); assert.equal(searchDenied.status,400);
  const emptySearch=(await post('/native-search-candidates',{ query:'', operatorConfirmed:true })).data; assert.equal(emptySearch.providerTokenRequired,false); assert.equal(emptySearch.status,'MISSING_QUERY'); assert.equal(emptySearch.retryPlan.required,true); assert.equal(emptySearch.sourcesBecomeDigitalTwinObjects,true);
  const nativeDenied=await fetch(`${base}/api/mission-runtime-events/native-fetch-evidence`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ url:'https://example.com' }) }); assert.equal(nativeDenied.status,400);
  const nativeFetch=(await post('/native-fetch-evidence',{ url:'notaurl', operatorConfirmed:true })).data; assert.equal(nativeFetch.nativeInternetAttempted,true); assert.equal(nativeFetch.nativeInternetUsed,false); assert.equal(nativeFetch.providerTokenRequired,false); assert.equal(nativeFetch.retrieval.status,'FAILED'); assert.ok(nativeFetch.evidencePacket.missingInformation.length > 0);
  const screenshotDenied=await fetch(`${base}/api/mission-runtime-events/capture-evidence-screenshot`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ url:'https://example.com' }) }); assert.equal(screenshotDenied.status,400);
  // An unsafe/invalid URL is blocked by the DNS/redirect guard BEFORE the
  // browser is invoked, so no live capture is attempted and the status is NOT_CAPTURED.
  const screenshot=(await post('/capture-evidence-screenshot',{ url:'notaurl', operatorConfirmed:true })).data; assert.equal(screenshot.liveBrowserScreenshotCaptureAttempted,false); assert.equal(screenshot.metadata.screenshotStatus,'NOT_CAPTURED');
  // A private/loopback URL is likewise blocked before the browser (SSRF guard).
  const blockedShot=(await post('/capture-evidence-screenshot',{ url:'http://169.254.169.254/latest/meta-data', operatorConfirmed:true })).data; assert.equal(blockedShot.liveBrowserScreenshotCaptureAttempted,false); assert.equal(blockedShot.metadata.screenshotStatus,'NOT_CAPTURED');
  setInternetAccessEnabled({enabled:false,actor:'mission-runtime-test',reason:'prove mission fetch obeys global internet disable'});
  const globallyBlocked=await fetch(`${base}/api/mission-runtime-events/native-fetch-evidence`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'https://example.com',operatorConfirmed:true})});assert.equal(globallyBlocked.status,403);const blockedBody:any=await globallyBlocked.json();assert.equal(blockedBody.nativeInternetUsed,false);
  const deniedSession=await fetch(`${base}/api/mission-runtime-events/sessions`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ command:'build an app' }) }); assert.equal(deniedSession.status,400);
  const session=(await post('/sessions',{ command:'build an app and narrate progress', operatorConfirmed:true })).data; assert.ok(String(session.sessionId).startsWith('mission-')); assert.ok(session.eventLog.length >= 1); assert.ok(session.narrationQueue.length >= 1);
  const restored=(await get(`/sessions/${session.sessionId}`)).data; assert.equal(restored.sessionId,session.sessionId);
  const appended=(await post(`/sessions/${session.sessionId}/events`,{ type:'visual_state_updated', phase:'planning', summary:'Build Tree visible.', spokenNarration:'I am showing the Build Tree now.', operatorConfirmed:true, approvalId:'append-event-1', approvalEpoch:0 })).data; assert.ok(appended.eventLog.some((e:any)=>e.summary==='Build Tree visible.')); assert.ok(appended.narrationQueue.includes('I am showing the Build Tree now.'));
  const streamRes=await fetch(`${base}/api/mission-runtime-events/sessions/${session.sessionId}/stream`); assert.equal(streamRes.status,200); assert.ok(String(streamRes.headers.get('content-type')).includes('text/event-stream')); const streamText=await streamRes.text(); assert.ok(streamText.includes('mission-state')); assert.ok(streamText.includes(session.sessionId));
  // Delta stream (#9): the initial connection (no cursor) is ONE full snapshot
  // tagged with a resume cursor. A reconnect with ?after=<cursor> streams ONLY
  // the events after that cursor (deltas) and NEVER re-sends the full snapshot.
  const eventCount = appended.eventLog.length; assert.ok(eventCount >= 2, 'session has multiple events to delta over');
  assert.ok(streamText.includes(`"cursor":${eventCount}`), 'initial snapshot carries the resume cursor');
  const deltaRes = await fetch(`${base}/api/mission-runtime-events/sessions/${session.sessionId}/stream?after=${eventCount - 1}`); assert.equal(deltaRes.status,200); const deltaText = await deltaRes.text();
  assert.ok(!deltaText.includes('mission-state'), 'delta reconnect must NOT re-send the full snapshot');
  assert.ok(!deltaText.includes('narrationQueue'), 'delta reconnect must NOT include the whole session body');
  assert.ok(deltaText.includes('mission-event'), 'delta reconnect emits per-event deltas');
  assert.ok(deltaText.includes('"delivered":1'), 'exactly the one unseen event is delivered');
  assert.ok(deltaText.length < streamText.length, 'a delta payload is smaller than the full snapshot');
  // A cursor already at the end yields zero deltas — no full re-snapshot per poll.
  const caughtUpRes = await fetch(`${base}/api/mission-runtime-events/sessions/${session.sessionId}/stream?after=${eventCount}`); const caughtUpText = await caughtUpRes.text();
  assert.ok(!caughtUpText.includes('mission-state'), 'a caught-up client is never re-snapshotted');
  assert.ok(caughtUpText.includes('"delivered":0'), 'a caught-up client receives zero deltas');
  console.log('mission runtime events runtime test passed');
}
main().catch((error)=>{ console.error(error); process.exitCode=1; }).finally(()=>{setInternetAccessEnabled({enabled:false,actor:'mission-runtime-test',reason:'restore local-only after test'});server?.close();});
