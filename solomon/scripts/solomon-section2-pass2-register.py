"""Record second-pass evidence without replacing the first-pass reports."""
import collections, datetime, hashlib, json, pathlib, subprocess
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'.test-runtime/section2-pass2-20260913'
REPORT='reports/solomon-section2-pass2-2026-09-13'
now=datetime.datetime.now(datetime.timezone.utc).isoformat()
load=lambda path:json.loads((ROOT/path).read_text())
rel=lambda path:str(path.relative_to(ROOT))
plan=load('docs/SOLOMON_SECTION2_CLOSURE_PLAN.json')
regressions=load(rel(OUT/'regressions.json'))
typecheck=load(rel(OUT/'typecheck.json'))
voice_before=load(rel(OUT/'source-kokoro/kokoro-resident.json'))
voice_after=load(rel(OUT/'source-kokoro-after/kokoro-resident.json'))
frozen=load(rel(OUT/'kokoro-resident.json'))
cleanup=load(rel(OUT/'speech-artifact-and-cleanup.json'))
extra=[('production-job-durability','production-durability-final.log',7),('heavy-job-admission','heavy-admission-after.log',4),('kokoro-resident-lifecycle','kokoro-lifecycle-after.log',4)]
checks=[dict(row) for row in regressions]
for name,log,minimum in extra:
 text=(OUT/log).read_text()
 assert text.count('PASS ')>=minimum and 'AssertionError' not in text,log
 checks.append(dict(name=name,status='PASS',exitCode=0,log=rel(OUT/log),scope='Bounded source test; real SQLite/processes or injected workers as described in the test.'))
checks.append(dict(name='typecheck',**typecheck,log=rel(OUT/'typecheck.log')))
assert all(row['status']=='PASS' for row in checks),checks
assert len(plan['tasks'])==51 and len({x['id'] for x in plan['tasks']})==51
notes={
'S02':('Pressure expiry now refuses browser/Godot launch, including after queue waits; Godot preserves prior output until admission. Injected entry-point checks passed. Kokoro now applies actual ONNX thread settings and kills its worker process group. Eight real speech WAVs verified and zero test-worker processes remained. Whole mixed-workload responsiveness, cancellation coverage and a supported daily envelope are still unproved.',['heavy-admission-after.log','speech-artifact-and-cleanup.json','source-kokoro-after/kokoro-resident.json']),
'S03':('Production intent, stage status and committed artifact references now persist in tenant-keyed SQLite. Separate-process queued/completed/crash/race tests and a fresh HTTP polling router passed. Interrupted stages report RECOVERY_REQUIRED and cannot automatically replay. Result-before-checkpoint reconciliation, retry/approval lineage, cancellation, durable notification delivery and restored cockpit panes remain open.',['production-durability-final.log','engine-knot-after.log']),
'M01':('The previous real-model 30-query result remains bounded historical evidence. This pass fixed loss of semantic hits outside the newest 200 memory records using current-record ID lookup; 205 newer storage fixtures passed. This used synthetic embeddings, not a new model-quality benchmark. No-answer, contradictions, distractors and larger vector-corpus coverage remain open.',['semantic-memory-recall-after.log']),
'M03':('Current-memory lookup checks active status, tenant and project, retains older hits, and returns current content instead of old vector text. Combined type/project filtering now honors both. Inactive and restored-row tests passed using explicit storage fixtures. Full delete/supersede/restore APIs, stale-vector relevance, cached-answer invalidation, backup recovery and project-aware candidate selection remain open.',['semantic-memory-recall-after.log','local-vector-reindex-after.log']),
'V01':('Existing frozen Kokoro failed its 120-second load deadline. The source Python worker produced real non-silent audio; after ONNX session configuration its three warm syntheses took 14.170, 11.298 and 6.997 seconds, all above the declared 5-second budget; cold load took 15.550 seconds. No physical microphone/speaker loop was attempted. Native system-voice failure and everyday speech readiness remain open.',['kokoro-resident.json','source-kokoro/kokoro-resident.json','source-kokoro-after/kokoro-resident.json']),
'V02':('Cancellation while loading, disposal during synthesis, queued stale turns, late child events and load-timeout cleanup now have passing source regressions. Actual source-worker cancellation returned in 236 ms, a replacement WAV succeeded, and all test worker process groups were reaped. Physical playback interruption, mute/permission changes, suspend/resume and end-to-end ownership remain unproved.',['kokoro-lifecycle-after.log','source-kokoro-after/kokoro-resident.json','speech-artifact-and-cleanup.json'])
}
for task in plan['tasks']:
 if task['id'] in notes:
  note,files=notes[task['id']]
  task['executionNote']=note
  task['evidence']=list(dict.fromkeys(task.get('evidence',[])+[rel(OUT/file) for file in files]))
plan['executionReports']=list(dict.fromkeys(plan.get('executionReports',[])+['reports/solomon-section2-execution-2026-09-13.md',REPORT+'.md']))
plan['executionReport']=REPORT+'.md';plan['updatedAt']=now
plan['note']='Live acceptance register. PASS requires the full stated acceptance; bounded subproofs and test fixtures do not close broader everyday-use requirements. New Solomon packaging remains on hold.'
(ROOT/'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json').write_text(json.dumps(plan,indent=2)+'\n')
counts=dict(collections.Counter(task['status'] for task in plan['tasks']))
source_paths=subprocess.check_output(['git','diff','--name-only'],cwd=ROOT,text=True).splitlines()+subprocess.check_output(['git','ls-files','--others','--exclude-standard'],cwd=ROOT,text=True).splitlines()
source_paths=sorted(set(p for p in source_paths if p.startswith(('server/','desktop/','tests/','scripts/')) and (ROOT/p).is_file()))
source_hashes={p:hashlib.sha256((ROOT/p).read_bytes()).hexdigest() for p in source_paths}
evidence_hashes={rel(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(OUT.rglob('*')) if p.is_file()}
result=dict(updatedAt=now,sourceHead=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),packageBuilt=False,taskCounts=counts,checks=checks,
 voice=dict(existingExecutable=frozen,sourceBefore=voice_before,sourceAfter=voice_after,independentArtifactAndCleanupCheck=cleanup),
 sourceSha256=source_hashes,evidenceSha256=evidence_hashes,tasks=plan['tasks'],finalPackageReplays=plan['finalPackageReplays'],
 limitations=['No real-model reasoning rerun, no new live provider or hardware proof, no whole-workload endurance pass.','Speech before/after was measured serially on a loaded desktop, not under controlled identical cache/load conditions. Thread settings were directly confirmed; these runs do not establish a general speedup ratio.','Synthetic embeddings and synthetic engine effects establish source behavior, not general engine quality or completed external actions.'])
(ROOT/(REPORT+'.json')).write_text(json.dumps(result,indent=2)+'\n')
lines=['# Solomon section 2 — second pass',f'Updated {now}. Source `{result["sourceHead"][:12]}` plus the working-tree file hashes in the companion JSON.','',
'**This pass implemented and tested four areas. The overall section 2 work remains unfinished. No Solomon app, installer or release bundle was built.**','',
'## What changed and what passed','',
'- **Resource admission:** browser/Godot work now reports deferred if pressure outlasts the wait. Queue waits recheck pressure. Godot creates its project and replaces output only after admission. Four injected entry-point checks passed.',
'- **Durable production jobs:** accepted requests and stage results survive restart. Atomic ownership prevents a second process from replaying the same job. Crashes between stages retain completed artifacts; a crash after an effect but before its checkpoint stays uncertain. Fresh HTTP polling returns saved jobs for the requested tenant. Seven durability checks passed; repair and console regressions also passed.',
'- **Memory recall:** a valid vector hit no longer disappears because the memory is older than the newest 200 records. Current content, active status, tenant and project are checked by ID; combined type/project filtering honors both. The recall suite passed 12/12 with 205 newer storage fixtures and synthetic embeddings.',
'- **Speech lifecycle:** cancelled loading turns cannot later synthesize stale replies. Disposal settles active/queued calls; failed loads are reaped. Cancellation kills the owned worker process group, including the frozen Python child. Four injected lifecycle checks passed. Real source-worker cancellation returned in 236 ms; replacement synthesis succeeded. Eight WAVs passed independent Python wave parsing, and zero test-worker processes remained.','',
'## Real speech latency remains a failed gate','',
'Budget declared before testing: cold load ≤120 seconds, warm synthesis ≤5 seconds per utterance, cancellation ≤500 ms. These are probe budgets; a two-minute allowed load is not a claim of acceptable interactive startup.','',
'| Backend/run | Cold load | Warm synthesis, three utterances | Cancel | Result |','|---|---:|---|---:|---|',
f'| Existing frozen executable | {frozen["coldLoad"]["elapsedMs"]/1000:.3f}s; timed out | Not reached | Not reached | FAIL |',
f'| Source before thread fix | {voice_before["coldLoad"]["elapsedMs"]/1000:.3f}s | '+', '.join(f'{r["elapsedMs"]/1000:.3f}s' for r in voice_before['turns'])+f' | {voice_before["cancellation"]["elapsedMs"]}ms | Warm budget FAIL |',
f'| Source after thread fix | {voice_after["coldLoad"]["elapsedMs"]/1000:.3f}s | '+', '.join(f'{r["elapsedMs"]/1000:.3f}s' for r in voice_after['turns'])+f' | {voice_after["cancellation"]["elapsedMs"]}ms | Warm budget FAIL |','',
'The Kokoro constructor created an unrestricted ONNX session despite the launcher setting a thread-limit environment variable. The source worker now constructs the actual session with three intra-op threads, one inter-op thread, sequential execution and spinning disabled; readiness receipts confirm those settings. ONNX documents these controls in [its thread-management reference](https://onnxruntime.ai/docs/performance/tune-performance/threading.html). The installed local kokoro-onnx version inspected was 0.4.7; the executable was not rebuilt.','',
'Both source runs produced non-silent audio, but all six timed warm calls missed the five-second budget. Host pressure was WARN during both runs, cache/load conditions were not controlled, and no physical listening or microphone loop was tested. Faster observed source timings do not close V01 or the broader everyday-use requirement.','',
'## Validation and reproduction','',f'{len(checks)-1} focused source suites passed; TypeScript `tsc --noEmit` '+typecheck['status']+f' ({typecheck["elapsedSeconds"]} seconds). No complete repository-wide test run was claimed. The first engine-knot replay exposed an old assertion expecting “geometry”; it was aligned with the earlier truthful “source mesh topology” label and the replay passed.','',
'| Check | Status | Evidence |','|---|---|---|']
for row in checks:
 path=pathlib.Path(row['log']);path=path if path.is_absolute() else ROOT/path
 lines.append(f'| {row["name"]} | {row["status"]} | [{path.name}]({path}) |')
lines+=['','Reproduce source checks with `python3 scripts/solomon-section2-pass2-checks.py`. It creates fresh isolated profiles and a new receipt directory, runs serially, and fails on a skipped or failed suite. Run the real speech proof with `SOLOMON_PROOF_TTS_BACKEND=source SOLOMON_PROOF_DIR=<fresh-directory> node scripts/solomon-section2-kokoro-resident-proof.mjs`; omit the backend override to test the existing frozen helper. These commands never package Solomon.','',
'## Current complete unfinished-work list','',
f'The original acceptance contract remains **51 tasks: {counts.get("PASS",0)} PASS, {51-counts.get("PASS",0)} unfinished**, plus five deferred package replays. This pass closes bounded defects without promoting a broad capability to PASS. The prior execution report and its raw receipts are preserved.','',
'Priority next: reconcile durable engine receipts and rebuild saved cockpit views; bring speech below the declared budget and prove the physical loop; finish memory no-answer/correction/ingestion coverage; repair the failing real-model answer corpus; then continue artifact quality, connector, hardware and integrated-workload acceptance.','']
for task in plan['tasks']:
 if task['status']=='PASS':continue
 lines += [f'### {task["id"]} — {task["title"]} ({task["status"]})','',task['workAndAcceptance'],'', 'Current evidence boundary: '+task['executionNote'],'']
lines+=['## Final package replays — deferred','']
for task in plan['finalPackageReplays']:lines.append(f'- **{task["id"]} — {task["status"]}:** {task["acceptance"]}')
(ROOT/(REPORT+'.md')).write_text('\n'.join(lines)+'\n')
print(json.dumps(dict(report=REPORT+'.md',checks=len(checks),taskCounts=counts),indent=2))
