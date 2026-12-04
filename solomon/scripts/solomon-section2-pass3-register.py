"""Register measured third-pass evidence; never build or package Solomon."""
import collections, datetime, hashlib, json, pathlib, subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / '.test-runtime/section2-pass3-20260913'
REPORT = 'reports/solomon-section2-pass3-2026-09-13'
load = lambda path: json.loads(path.read_text())
rel = lambda path: str(path.relative_to(ROOT))
now = datetime.datetime.now(datetime.timezone.utc).isoformat()
plan = load(ROOT / 'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json')
checks = load(OUT / 'checks/checks.json')
voice = {name: load(OUT / name / 'kokoro-resident.json') for name in ['speech-threads3', 'speech-threads1', 'speech-after']}
independent = load(OUT / 'speech-independent-check.json')
assert len(checks) == 9 and all(row['status'] == 'PASS' and row['exitCode'] == 0 for row in checks)
assert independent['status'] == 'PASS' and independent['wavCount'] == 12
assert len(plan['tasks']) == len({row['id'] for row in plan['tasks']}) == 51
assert len(plan['finalPackageReplays']) == 5
notes = {
    'S02': ('Prior browser/Godot admission fixes remain historical evidence. This pass streams and caches the large Kokoro model fingerprint during load, so cancellation does not wait on synchronous model hashing after synthesis. Phase timings and six injected lifecycle cases passed; the final real source run met its three warm-call budgets. All 12 WAVs across three runs passed independent checks and no test workers remained. Loaded/cold runs varied substantially; full workload responsiveness, memory/CPU/disk instrumentation and a supported everyday envelope remain unproved.', ['checks/kokoro-resident-lifecycle.log', 'speech-after/kokoro-resident.json', 'speech-independent-check.json']),
    'S03': ('Accepted jobs and stage checkpoints persist in tenant-keyed SQLite. Immutable stage-result receipts now retain artifact SHA256, size, resolved path and request/stage digests before the next checkpoint. A fresh process recovered a result after a crash between receipt commit and checkpoint without replaying the engine. Read-only reconciliation and idempotent restoration to existing local-primary console panes passed. An effect before receipt commit remains uncertain; unfinished stages are not automatically resumed. Retry/approval lineage, task cancellation, durable notification delivery, interactive restore controls and multi-account console recovery remain open.', ['checks/production-result-recovery.log', 'checks/production-job-durability.log', 'checks/engine-knot.log']),
    'G01': ('Production submission/list/poll/recovery/restore routes now bind the requested tenant to the server-owned session account, with the existing local-primary guest policy. HTTP tests reject selecting another account and restrict shared-wall restoration to local primary. This is a bounded route fix, not full authentication or whole-product security coverage. Entry-point inventory, shared evidence-wall account isolation and the remaining attack-surface acceptance are unfinished.', ['checks/production-result-recovery.log', 'checks/production-job-durability.log']),
    'G03': ('Separate-process recovery retained a committed result receipt across exit before the job checkpoint. Reconciliation rejects changed or missing files, symlink retargeting and changed request definitions; restoring original bytes at the original path succeeds without re-execution. The receipt database remains a trusted local store, not a tamper-proof authority. Audit append crash, realistic profile/backup restoration, credential isolation and final-package recovery remain unproved.', ['checks/production-result-recovery.log']),
    'V01': ('Final source Kokoro run: load 2.778s; three warm calls 1.543, 2.878 and 1.546s; replacement 1.327s. This single run passed the declared file-synthesis probe. Earlier third-pass three-thread calls were 2.864/9.363/6.151s and one-thread calls 30.630/14.235/2.883s, so repeatable everyday latency is not established. Default remains three threads. Twelve real WAVs independently verified. Prior frozen-helper/native-system-voice failures were not rerun or closed; no physical microphone/speaker loop or audible-content review was performed.', ['speech-threads3/kokoro-resident.json', 'speech-threads1/kokoro-resident.json', 'speech-after/kokoro-resident.json', 'speech-independent-check.json']),
    'V02': ('Six injected worker lifecycle cases pass, including cancellation while the model fingerprint is streaming and rejection of an overdue response even if its data callback beats the timeout callback. Final real source cancellation returned in 4ms; replacement synthesis succeeded and all test workers exited. Timers cannot guarantee responsiveness during arbitrary event-loop stalls. Physical playback interruption, mute/permission changes, suspend/resume and end-to-end ownership remain unproved.', ['checks/kokoro-resident-lifecycle.log', 'checks/voice-supersede.log', 'speech-after/kokoro-resident.json']),
}
for task in plan['tasks']:
    if task['id'] in notes:
        note, files = notes[task['id']]
        task['executionNote'] = note
        task['evidence'] = list(dict.fromkeys(task.get('evidence', []) + [rel(OUT / file) for file in files]))
        if task['id'] in ['G01', 'G03'] and task['status'] == 'OPEN':
            task['status'] = 'IN_PROGRESS'
plan['executionReports'] = list(dict.fromkeys(plan.get('executionReports', []) + [REPORT + '.md']))
plan['executionReport'] = REPORT + '.md'
plan['updatedAt'] = now
(ROOT / 'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json').write_text(json.dumps(plan, indent=2) + '\n')
counts = dict(collections.Counter(task['status'] for task in plan['tasks']))
source_paths = subprocess.check_output(['git', 'diff', '--name-only'], cwd=ROOT, text=True).splitlines()
source_paths += subprocess.check_output(['git', 'ls-files', '--others', '--exclude-standard'], cwd=ROOT, text=True).splitlines()
source_paths = sorted(set(p for p in source_paths if p.startswith(('server/', 'desktop/', 'tests/', 'scripts/')) and (ROOT / p).is_file()))
result = dict(updatedAt=now, sourceHead=subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
    packageBuilt=False, taskCounts=counts, checks=checks, voice=voice, independentAudioCheck=independent,
    runtime=load(OUT / 'runtime-metadata.json'), tasks=plan['tasks'], finalPackageReplays=plan['finalPackageReplays'],
    sourceSha256={p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in source_paths},
    evidenceSha256={rel(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(OUT.rglob('*')) if p.is_file()},
    limitations=['Recovery tests use synthetic engine effects and real SQLite/files/process exits; they do not prove engine output quality or external-service execution.',
        'Reconciliation is a read-only derived view. It never mutates ownership or resumes unfinished engines. Effects before receipt commit remain uncertain.',
        'Console restoration is exposed through the existing backend route for the local primary account only. No interactive restore control or multi-account wall was built.',
        'Speech runs used changing host load and cache conditions. No general speedup ratio, sustained workload acceptance or physical audio proof is claimed.',
        'No new reasoning, memory-quality, live connector, hardware, second-host or installed-package proof in this pass.'])
(ROOT / (REPORT + '.json')).write_text(json.dumps(result, indent=2) + '\n')
lines = ['# Solomon section 2 — third pass', '', f'Updated {now}. Source `{result["sourceHead"][:12]}` plus the working-tree hashes in the companion JSON.', '',
    '**Recovery implementation and focused regressions passed. The final real source-speech probe also passed its budgets. Section 2 remains unfinished; no Solomon app, installer or release bundle was built.**', '',
    '## Implemented and verified', '',
    '- Durable engine-result receipts now bridge a crash after receipt commit but before the stage checkpoint. Recovery rechecks file bytes, resolved path and request/stage identity. A fresh process recovered verified results without rerunning the engine. Effects that occur before the receipt is committed still require reconciliation.',
    '- The existing console can restore saved results through the backend using stable pane IDs. Verified artifacts appear as completed; unresolved stages remain blocked. Repeated restoration creates no duplicate panes or managed engine starts. This is limited to the local primary account because the existing shared evidence wall is not isolated for multiple accounts.',
    '- Production routes now bind account selection to the server-owned session identity, following the existing local-primary guest policy. Tests reject cross-account requests. This does not close the whole-product security requirement.',
    '- Kokoro records text-processing, inference and output-write timings. The adapter streams and caches its model fingerprint during load, eliminating the synchronous full-model read after synthesis. Cancellation can settle while hashing is pending; overdue success callbacks are rejected. The default remains three inference threads.', '',
    'The recovery suite covers seven groups: receipt/checkpoint crash, partial pipeline, effect without receipt, missing/changed/retargeted artifact, changed request, console restoration and account-bound HTTP access. These use actual SQLite, process exits and files with synthetic engine effects. They establish recovery behavior, not generated artifact quality.', '',
    '## Speech measurements', '',
    'Declared probe budgets: load ≤120s, warm synthesis ≤5s per utterance, cancellation ≤500ms. The load allowance is a timeout budget, not acceptable everyday startup. Every row used the actual source Python worker and resident JavaScript adapter. No frozen helper was rebuilt.', '',
    '| Run | Model load | Three warm calls | Cancellation | Probe |', '|---|---:|---|---:|---|']
for name, receipt in voice.items():
    label = {'speech-threads3': 'Three threads, initial profiling', 'speech-threads1': 'One-thread experiment', 'speech-after': 'Three threads, final adapter'}[name]
    times = ', '.join(f'{turn["elapsedMs"]/1000:.3f}s' for turn in receipt['turns'])
    lines.append(f'| {label} | {receipt["coldLoad"]["elapsedMs"]/1000:.3f}s | {times} | {receipt["cancellation"]["elapsedMs"]}ms | {receipt["status"]} |')
lines += ['', 'The final run passed all three warm-call budgets, cancelled in 4ms, reloaded in 2.232s and synthesized its replacement in 1.327s. Independent Python wave parsing, PCM energy checks and SHA256 verified all 12 WAVs across the three runs. No test worker remained.', '',
    'Earlier slow runs were dominated by inference. The first post-synthesis synchronous model digest added 823ms in the three-thread run and 1,982ms in the one-thread run. The final adapter computes that large digest during model loading; final WAV digest measurements were 0–1ms. Host pressure was WARN and cache/load conditions were not controlled. These observations do not establish a general performance improvement ratio. One passing run does not close V01: loaded-run variability, prior frozen-helper/native-voice failures and the physical conversation loop remain unresolved.', '',
    'The initial injected lifecycle test attempt failed because a test helper was declared below its first use. The helper was corrected and both the focused replay and final registered suite passed. The failed attempt remains in raw evidence. No failed test was counted as passing.', '',
    '## Validation and reproduction', '',
    'Eight affected suites and the server TypeScript check passed. This was a focused replay, not a full repository test run.', '',
    '| Check | Result | Time | Evidence |', '|---|---|---:|---|']
for row in checks:
    path = pathlib.Path(row['log']); path = path if path.is_absolute() else ROOT / path
    lines.append(f'| {row["name"]} | {row["status"]} | {row["elapsedSeconds"]}s | [{path.name}]({path}) |')
lines += ['', 'Run `python3 scripts/solomon-section2-pass3-checks.py` for a fresh serial replay with isolated profiles. It fails if any suite fails, skips or times out. Run `SOLOMON_PROOF_TTS_BACKEND=source SOLOMON_PROOF_DIR=<fresh-directory> node scripts/solomon-section2-kokoro-resident-proof.mjs` for the real voice probe. `SOLOMON_KOKORO_THREADS=1` selects the optional experiment; omit it for the default. No command packages Solomon.', '',
    'Existing API: `GET /api/productions/:jobId/recovery` verifies saved results. `POST /api/productions/:jobId/restore` with JSON `{"sessionId":"saved-review"}` reopens verified results in the existing local-primary evidence wall. Account selection remains bound to the request session. An uncertain stage is never executed by either endpoint. Recovery is a derived read-only view; ordinary polling retains the saved lifecycle state. The UI does not yet offer a restore control.', '',
    'Recovery boundaries: no receipt means no verified result; old jobs without receipts remain historical records. Verification requires a nonempty local regular file up to 1 GiB, with a five-second streaming-hash timeout. Missing, remote, directory, oversized or altered artifacts cannot be promoted to verified output. The local database itself is trusted; this is not protection against an attacker rewriting the entire receipt store.', '',
    '## Full remaining-work register', '',
    f'**51 acceptance tasks: {counts.get("PASS", 0)} PASS and {51-counts.get("PASS", 0)} unfinished**, plus five deferred package replays. Current statuses: ' + ', '.join(f'{number} {status}' for status, number in counts.items()) + '.', '',
    'G01 and G03 move from OPEN to IN_PROGRESS because this pass establishes bounded account-binding and integrity evidence. No broad requirement was promoted to PASS. Earlier reports and their receipts remain preserved.', '',
    'Next priorities: persist retry/approval lineage and notification delivery; provide explicit reconciliation for effects without receipts and safe unfinished-stage recovery; finish account-isolated console restoration; prove repeated loaded speech and the physical audio loop; then continue memory correction/no-answer coverage, failing real-model reasoning, artifact quality, connectors, hardware and integrated everyday acceptance.', '']
for task in plan['tasks']:
    if task['status'] == 'PASS': continue
    lines += [f'### {task["id"]} — {task["title"]} ({task["status"]})', '', task['workAndAcceptance'], '', 'Current evidence boundary: ' + task['executionNote'], '']
lines += ['## Final package replays — deferred', '']
for task in plan['finalPackageReplays']:
    lines.append(f'- **{task["id"]} — {task["status"]}:** {task["acceptance"]}')
(ROOT / (REPORT + '.md')).write_text('\n'.join(lines) + '\n')
print(json.dumps(dict(report=REPORT + '.md', checks=len(checks), taskCounts=counts), indent=2))
