"""Refresh the claim register from explicit receipts; absence never becomes PASS."""
import datetime, hashlib, json, pathlib, subprocess
ROOT=pathlib.Path(__file__).resolve().parents[1]
RUN=ROOT/'.test-runtime/section2-20260913'
PLAN=ROOT/'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json'
def read(name):
    p=RUN/name
    return json.loads(p.read_text()) if p.exists() else {}
def receipt(name): return str((RUN/name).relative_to(ROOT))
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
plan=json.loads(PLAN.read_text())
updates={
 'S01':('PASS',[], 'Every existing task and all fourteen areas are represented in this register; this is coverage accounting, not a capability pass.'),
 'S02':('IN_PROGRESS',['memory-pressure-regression.log','routing-tandem-regression.log','reasoning.json'],'Retained swap no longer triggers pressure by itself; OS/paging telemetry and recovery hysteresis tested. Whole-workload admission, child cleanup and sustained latency remain open.'),
 'S03':('IN_PROGRESS',['pending-after.log','pending-concurrency-after.log'],'SQLite proposals survive separate processes and ambiguous claims require reconciliation. Full production-job persistence, receipt reconciliation and crash-at-result integration remain open.'),
 'S04':('IN_PROGRESS',['prerequisites.json','connections.json','robotics-bootstrap.json'],'Forty reasoning tasks and thirty retrieval queries exist. Full corpus diversity, compiler execution and external account/device prerequisites remain open.'),
 'R01':('FAIL',['reasoning.json','reasoning-qwen17.json'],'qwen3:0.6b passed 11/40 strict tasks; qwen3:1.7b passed 17/40 on the same corpus. Incorrect format and timeouts remain; arithmetic content was often correct. Broader quality and held-out workload acceptance are unfinished.'),
 'R02':('FAIL',['reasoning.json'],'Some real provider calls exceeded the 12-second inference budget. A supported daily workload envelope is not established.'),
 'C01':('IN_PROGRESS',['prerequisites.json','codegen-focused.json','codegen-qwen17.json'],'Compiler paths inventoried and one real-model JavaScript CLI attempted. Other languages are not proved by installed compiler names.'),
 'C02':('IN_PROGRESS',['codegen-real.log','codegen-after.log','codegen-focused.json','codegen-qwen17.json'],'Static site and fixed full-stack archetype checks ran. The specialized coder failed the focused CLI validation; qwen3:1.7b passed the same CLI with independently checked Fibonacci output. Broad build-to-spec and debugging acceptance remain open.'),
 'C03':('IN_PROGRESS',['codegen-validation-feedback.log','codegen-repair-regression.log'],'Real child-process TAP failures now reach repair feedback instead of just the command failure. Injected repair-loop regression is distinct from a real-model debugging proof.'),
 'C04':('IN_PROGRESS',['codegen-real.log','codegen-after.log'],'Modification test exposed inherited model configuration changing a fallback-only expectation; test now isolates the fallback and keeps the configured model for its explicit live subcase. Arbitrary editing quality remains open.'),
 'W01':('IN_PROGRESS',['codegen-real.log'],'Automated website creation checks passed; human design review and held-out briefs are still required.'),
 'W02':('IN_PROGRESS',['codegen-real.log'],'Existing Chromium interactions ran; full accessibility and cross-browser acceptance remain open.'),
 'A01':('IN_PROGRESS',['codegen-real.log'],'Fixed full-stack scaffold passed its API/persistence checks. Production database/authentication and arbitrary applications remain unproved.'),
 'T01':('IN_PROGRESS',['godot-real.log','godot-review.json'],'Real native Godot evidence-graph rendering passed. Reference-driven Blender/FFmpeg work and source cockpit review remain open.'),
 'F01':('IN_PROGRESS',['text-to-geometry.log','robotics-after.json'],'Structured Manifold geometry runs. General engineering design, requirements, units and tolerance coverage remain open.'),
 'V01':('FAIL',['native-tts.log','native-tts-source.log'],'Existing and freshly compiled system speech workers timed out warming; macOS say also timed out. Microphone, speaker and end-to-end physical voice remain unproved.'),
 'V02':('IN_PROGRESS',['native-tts-source.log'],'Native cancellation/replacement could not reach execution because warm-up failed; physical interruption proof remains open.'),
 'V03':('IN_PROGRESS',['personality-grounded.log'],'Grounded facts stayed invariant in text personality fixtures; audible quality and ordinary sessions remain unreviewed.'),
 'O01':('IN_PROGRESS',['research.json'],'Two actual public OSIRIS operations returned source receipts and passed cache replay. Full article retrieval and independent corroboration remain open.'),
 'M01':('IN_PROGRESS',['memory.json','memory-after.json','memory-cold-after.json'],'Initial run exposed cold embedding misses. Warm and cold replays passed 30/30 with all fifteen documents embedded. No-answer, contradiction and harder distractor coverage remain open.'),
 'M03':('IN_PROGRESS',['vector-reindex.log','semantic-recall-regression.log'],'Reindexing atomically replaces old chunks and clears empty sources without crossing tenant/source-type boundaries. Full memory deletion/restart/restore and cached-answer invalidation remain open.'),
 'X01':('IN_PROGRESS',['connections.json'],'Configured metadata inspected without secrets. One Gmail OAuth profile and zero distributed workers found in the source profile; a profile is not a verified live account. Full provider/action matrix remains open.'),
}
for task in ['F03','RB03','K01','K02','K04']:
    updates[task]=('BLOCKED_EXTERNAL',['connections.json'],'No named physical target/second host and connection details supplied for the required real-device proof. Local simulation, loopback and schemas cannot close this requirement.')
robot=read('robotics-after.json')
updates['RB01']=('PASS' if robot.get('status')=='PASS' else 'IN_PROGRESS',['robotics-real.log','robotics-bootstrap.json','robotics-after.json','robotics-after.log','robotics-artifacts.json'],
    'Dedicated pinned runtime provisioned after missing dependencies were found. Latest real CAD/FK/IK result is in robotics-after; startup timeout alone is not a pass.')
media=read('media.json')
if media:
    updates['D301']=('IN_PROGRESS',['media.json','triposr-real.log'],'Actual TripoSR attempt and independent mesh inspection recorded. General subject quality, source cockpit integration and broader subjects remain open.')
    updates['V01'][1].append('media.json')
checks=read('checks.json')
groups={1:'Coverage and prerequisites',2:'Resources and durable work',3:'Retrieval, reasoning and research',4:'Voice and personality',5:'Software creation and debugging',6:'Media, 3D, fabrication, robotics, connectors, mesh and Kingmaker'}
def group(task):
    i=task['id']
    if i in ['S01','S04','G01','G02']:return 1
    if i in ['S02','S03','S05','G03']:return 2
    if i.startswith(('R','M','O')) and not i.startswith('RB'):return 3
    if i.startswith('V'):return 4
    if i.startswith(('C','W','A')):return 5
    return 6
for task in plan['tasks']:
    status,names,note=updates.get(task['id'],('OPEN',[],'Not closed by this execution. The full acceptance below remains required.'))
    task.update(status=status,executionGroup=group(task),evidence=[receipt(n) for n in names if (RUN/n).exists()],executionNote=note)
plan['executionReport']='reports/solomon-section2-execution-2026-09-13.md'
plan['updatedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
PLAN.write_text(json.dumps(plan,indent=2)+'\n')
assert len(plan['tasks'])==51 and all(any(t['area']==a for t in plan['tasks']) for a in plan['areas'])
changed=subprocess.check_output(['git','diff','--name-only'],cwd=ROOT,text=True).splitlines()
new=subprocess.check_output(['git','ls-files','--others','--exclude-standard'],cwd=ROOT,text=True).splitlines()
sourceFiles={p:digest(ROOT/p) for p in sorted(set(changed+new)) if p.startswith(('server/','scripts/','tests/')) and (ROOT/p).is_file()}
evidenceFiles={str(p.relative_to(ROOT)):digest(p) for p in sorted(RUN.glob('*')) if p.is_file() and p.suffix in ['.json','.log']}
counts={s:sum(t['status']==s for t in plan['tasks']) for s in sorted({t['status'] for t in plan['tasks']})}
report=dict(generatedAt=plan['updatedAt'],sourceHead=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
    sourceFileSha256=sourceFiles,evidenceFileSha256=evidenceFiles,packagingPolicy=plan['packagingPolicy'],newSolomonPackageBuilt=False,
    scope='Source/runtime work only. PASS applies to the named bounded task or subproof. Full everyday readiness remains unestablished.',
    taskCounts=counts,groups=groups,tasks=plan['tasks'],checks=checks,packagedReplays=plan.get('finalPackageReplays',[]), connectorMatrix='docs/SOLOMON_CONNECTOR_PROOF_MATRIX.md', languageBaseline='docs/SOLOMON_CODEGEN_LANGUAGE_BASELINE.md')
(ROOT/'reports/solomon-section2-execution-2026-09-13.json').write_text(json.dumps(report,indent=2)+'\n')
lines=['# Solomon section 2 — execution and remaining work','',f"Updated {plan['updatedAt']}. Source `{report['sourceHead'][:12]}` plus the source hashes in the companion JSON.",'',
 '**The six work groups are not all finished. No new Solomon application or installer was built.**', '',
 'The original 51-task checklist remains the acceptance contract. A real subproof does not close a broader capability. Every task below retains its complete remaining acceptance; failures, missing equipment and unrun work stay visible.', '',
 '## Current results','',
 '- Resource detection now uses OS pressure and paging activity; recovery hysteresis and bounded deferral regressions passed.',
 '- Pending proposals now persist in SQLite. Restart, one-shot execution, ambiguous claims, cancellation and replacement checks passed; complete production recovery is still open.',
 '- Real embedding retrieval: initial cold-start failures; warm and cold replays each passed 30/30. Reindexing now replaces stale chunks. No-answer and contradiction acceptance is still open.',
 '- Strict answer corpus: qwen3:0.6b passed 11/40 and qwen3:1.7b passed 17/40. Format compliance remains inadequate; the first run also timed out. Load conditions differed, so these runs do not establish a controlled speed comparison.',
 '- Two actual OSIRIS reads returned receipts and cached correctly; synthesis/corroboration is still open.',
 '- System speech warm-up timed out, including the freshly compiled source helper. Text personality and actual Godot rendering passed their bounded checks.',
 '- CodeGen exposed a fallback-test isolation issue and poor real-model output. Repair feedback now carries the actual test error. See the latest codegen receipts for replay outcomes.',
 '- Robotics dependencies were missing in the discovered CAD runtime. After provisioning, real CAD/FK/IK passed 10/10; STEP/STL/URDF artifacts are retained. The bootstrap smoke timeout is recorded separately.',
 '- TripoSR produced and independently reopened a real chair GLB (12,992 vertices, 25,976 faces). This does not prove broad subject quality.',
 '- Kokoro produced a verified non-silent WAV, but its cold process took 90.49 seconds. Physical voice and responsive startup remain open.',
 '- qwen3:1.7b generated a CLI that independently printed the correct Fibonacci sequence. The specialized coder failed the same task; one successful program does not establish arbitrary code generation.',
 '', '## Proof commands and receipts','', 'The first table rows retain the initial sweep, including failures. Later `after` receipts record repairs and supersede only the corresponding bounded checks. The current TypeScript check passed; both pending-production replays and the repair-feedback regression passed.', '',
 '| Check | Result | Scope | Receipt |','|---|---|---|---|']
for r in checks.get('results',[]): lines.append(f"| {r['name']} | {r['status']} | {r['scope']} | [{r['name']}]({ROOT/r['log']}) |")
for name in ['memory-cold-after.json','reasoning.json','reasoning-qwen17.json','research.json','robotics-bootstrap.json','robotics-after.json','media.json','codegen-focused.json','codegen-qwen17.json','codegen-after.json','typecheck-result.json']:
    p=RUN/name
    if p.exists():
        d=read(name);lines.append(f"| {name} | {d.get('status','See per-case results')} | Bounded scope inside receipt | [{name}]({p}) |")
lines+=['','Reproduce the focused source checks with `python3 scripts/solomon-section2-checks.py`; real reasoning, memory, research and CodeGen probes are the corresponding `scripts/solomon-section2-*-proof.ts` files, run with the repository tsx runner. Media probes use `python3 scripts/solomon-section2-media-proof.py`. These commands do not package Solomon.', '',
 'Provider/action prerequisites are in [the connector matrix](../docs/SOLOMON_CONNECTOR_PROOF_MATRIX.md); generated-language boundaries are in [the language baseline](../docs/SOLOMON_CODEGEN_LANGUAGE_BASELINE.md).', '', '## All remaining acceptance, by work group','']
for n,title in groups.items():
    lines += [f'### {n}. {title}','']
    for t in plan['tasks']:
        if t['executionGroup']!=n:continue
        lines += [f"**{t['id']} — {t['title']}: {t['status']}**",'',t['executionNote'],'',f"Acceptance still required unless marked PASS: {t['workAndAcceptance']}",'']
        if t['evidence']:lines += ['Evidence: '+', '.join(f'[{pathlib.Path(p).name}]({ROOT/p})' for p in t['evidence'])+'.','']
lines += ['## Deferred package replay','',
 'The five final package replays in the closure plan remain deferred. Source proofs cannot certify the installed build. Device/account requirements, subjective review and ordinary work sessions must be completed before packaging is resumed.', '',
 'Pressure flag interpretation was checked against the [Apple XNU flag definitions](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/event_private.h) and [the sysctl conversion](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_memorystatus_notify.c).', '']
(ROOT/'reports/solomon-section2-execution-2026-09-13.md').write_text('\n'.join(lines))
print(json.dumps(counts))
