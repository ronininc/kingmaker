"""Record the next two source-runtime phases and independently inspect their SQLite evidence."""
import collections, datetime, hashlib, json, pathlib, platform, re, sqlite3, subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / '.test-runtime/section2-pass4-20260913'
REPORT = 'reports/solomon-section2-pass4-2026-09-13'
load = lambda p: json.loads(p.read_text())
rel = lambda p: str(p.relative_to(ROOT))
now = datetime.datetime.now(datetime.timezone.utc).isoformat()
checks = {r['name']: r for r in load(OUT / 'checks/checks.json')}
checks.update({r['name']: r for r in load(OUT / 'final-history-checks/checks.json')})
assert len(checks) == 11 and all(r['status'] == 'PASS' and r['exitCode'] == 0 for r in checks.values())

def read_fixture(suite, database):
    text = (ROOT / checks[suite]['log']).read_text()
    runtime = pathlib.Path(re.search(r'^EVIDENCE_RUNTIME:(.+)$', text, re.M)[1])
    path = runtime / 'data/sqlite/nodes' / database
    connection = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    return connection, path

history, history_path = read_fixture('production-history', 'production-jobs.db')
confirmation, confirmation_path = read_fixture('production-history', 'pending-production.db')
inbox, inbox_path = read_fixture('production-notifications', 'production-jobs.db')
attempt_rows = [dict(row) for row in history.execute('SELECT * FROM production_history ORDER BY sequence')]
confirmation_rows = [dict(row) for row in confirmation.execute('SELECT * FROM confirmation_history ORDER BY sequence')]
notice_rows = [dict(row) for row in inbox.execute('SELECT * FROM production_notifications ORDER BY sequence')]
for row in attempt_rows + confirmation_rows + notice_rows:
    row['value'] = json.loads(row['value'])
repaired = [r['value'] for r in attempt_rows if r['job'] == 'repaired']
assert [r['kind'] for r in repaired] == ['ACCEPTED', 'ATTEMPT_STARTED', 'ATTEMPT_FINISHED', 'ATTEMPT_STARTED', 'ATTEMPT_FINISHED']
assert repaired[2]['ok'] is False and repaired[4]['ok'] is True
assert len(set(r['requestDigest'] for r in repaired)) == 1
confirmed = [r['value'] for r in confirmation_rows if json.loads(r['key']) == ['primary', 'conversation']]
assert [r['event'] for r in confirmed] == ['PROPOSED', 'CONFIRMED', 'RETRY_REQUIRED', 'CONFIRMED', 'EXECUTED']
assert confirmed[-1]['receiptId'] == 'artifact-proof-123'
assert len(set(r['requestDigest'] for r in confirmed)) == 1
assert confirmation.execute('SELECT count(*) FROM pending WHERE key=?', (json.dumps(['primary','conversation'], separators=(',',':')),)).fetchone()[0] == 0
assert 'private original request' not in json.dumps(confirmed)
complete = [r for r in notice_rows if r['job'] == 'complete']
assert len(complete) == 1 and complete[0]['acknowledged_at']
assert complete[0]['value']['status'] == 'COMPLETE'
assert {r['value']['status'] for r in notice_rows} == {'COMPLETE', 'PARTIAL', 'FAILED'}
assert not any(r['job'] == 'atomic' for r in notice_rows)
atomic = json.loads(inbox.execute("SELECT value FROM jobs WHERE tenant='primary' AND id='atomic'").fetchone()[0])
assert atomic['status'] == 'RUNNING'  # Terminal update rolled back with the failed inbox insert.
for connection in [history, confirmation, inbox]: connection.close()
independent = dict(status='PASS', scope='Read-only Python SQLite inspection of isolated fixtures, separate from the TypeScript implementation.',
    databases=[str(p) for p in [history_path, confirmation_path, inbox_path]], attemptRows=attempt_rows,
    confirmationRows=confirmation_rows, notificationRows=notice_rows, rolledBackJob=atomic)
(OUT / 'independent-sqlite-check.json').write_text(json.dumps(independent, indent=2) + '\n')

plan = load(ROOT / 'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json')
assert len(plan['tasks']) == 51 and len(plan['finalPackageReplays']) == 5
notes = {
    'S03': 'Earlier job/result receipts and local-primary console restoration remain proven within their recorded limits. This pass adds durable per-attempt starts/results, repair reports and proposal/confirmation/outcome history with original request digests, stable correlation IDs and available artifact receipt IDs. History writes precede effects; failed commits stop retries. Completion checkpoints and local inbox notices commit atomically; notices survive restart and repeat until explicit account-bound acknowledgement. Ten suites and TypeScript passed. Ambiguous effects before receipts, safe unfinished-stage recovery, execution cancellation, actor/action authorization lineage across all routes, interactive history/inbox/restore controls and multi-account console recovery remain open.',
    'G02': 'Pending-production history records proposal, confirmation, retries, cancellation, expiry and outcome under one request digest and correlation ID. The conversation path links an available persisted artifact ID to success. History is evidence only and cannot re-arm or execute a token; a retry still requires another confirmation and the existing route policy. This does not establish the provider/account/action matrix, actor identity across all routes, payload-bound grants, revocation or live-action acceptance. G02 remains OPEN.',
    'G03': 'Prior receipt/file-integrity recovery checks passed again. This pass additionally injects failed attempt-history and confirmation-history writes before effects, and failed inbox insertion during the terminal checkpoint. The former prevent effects/retries; the latter rolls back terminal completion rather than losing a notice. Fresh processes recover retry/confirmation history and inbox acknowledgements. Independent Python SQLite integrity and row-content checks passed on isolated fixtures. Full-profile backup recovery, audit/credential integrity, database tamper protection and final-package recovery remain unproved.',
}
for task in plan['tasks']:
    if task['id'] in notes:
        task['executionNote'] = notes[task['id']]
        task['evidence'] = list(dict.fromkeys(task.get('evidence', []) + [checks['production-history']['log'], checks['production-notifications']['log'], rel(OUT / 'independent-sqlite-check.json')]))
plan['executionReport'] = REPORT + '.md'
plan['executionReports'] = list(dict.fromkeys(plan.get('executionReports', []) + [REPORT + '.md']))
plan['updatedAt'] = now
(ROOT / 'docs/SOLOMON_SECTION2_CLOSURE_PLAN.json').write_text(json.dumps(plan, indent=2) + '\n')
counts = dict(collections.Counter(t['status'] for t in plan['tasks']))
paths = subprocess.check_output(['git','diff','--name-only'],cwd=ROOT,text=True).splitlines()
paths += subprocess.check_output(['git','ls-files','--others','--exclude-standard'],cwd=ROOT,text=True).splitlines()
paths = sorted(set(p for p in paths if p.startswith(('server/','desktop/','tests/','scripts/')) and (ROOT/p).is_file()))
result = dict(updatedAt=now, sourceHead=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(), packageBuilt=False,
    runtime=dict(node=subprocess.check_output(['node','--version'],text=True).strip(), python=platform.python_version(), sqlite=sqlite3.sqlite_version, platform=platform.platform()),
    phases=[dict(name='Durable retry and confirmation history',status='PASS',scope='Source-runtime behavior on isolated SQLite/process fixtures.'),
        dict(name='Durable completion inbox and acknowledged HTTP delivery',status='PASS',scope='Source backend plus real local HTTP client. No renderer, OS notification or external messaging proof.')],
    checks=list(checks.values()), independentCheck=rel(OUT/'independent-sqlite-check.json'), taskCounts=counts, tasks=plan['tasks'], finalPackageReplays=plan['finalPackageReplays'],
    sourceSha256={p:hashlib.sha256((ROOT/p).read_bytes()).hexdigest() for p in paths},
    evidenceSha256={rel(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(OUT.rglob('*')) if p.is_file()},
    limitations=['All engine effects in this pass are fixtures; no model, connector, hardware or speech quality rerun.',
        'History records evidence, not reusable permission. Full actor/account/action grant lineage and revocation remain open.',
        'Notification delivery is a local pull inbox, at-least-once until acknowledgement. No claim of exactly-once display, audible notification or human receipt.',
        'Existing UI has no new history/inbox controls. No historical inbox backfill for pre-change completed jobs, orphan-running-job notification migration, or automatic ambiguous-effect recovery was implemented.',
        'History and acknowledged notices are retained; pagination bounds reads, not total storage. Retention/archive policy and long-run storage sizing remain open.'])
(ROOT/(REPORT+'.json')).write_text(json.dumps(result,indent=2)+'\n')
lines = ['# Solomon section 2 — next two phases (fourth pass)', '', f'Updated {now}. Source `{result["sourceHead"][:12]}` plus the working-tree SHA256 manifest in the companion JSON.', '',
    '**Both scoped source-runtime phases passed: durable retry/confirmation history, and durable completion-inbox delivery. Ten affected suites and server TypeScript passed. No new Solomon app or package was built.**', '',
    '## Phase 1 — durable retry and confirmation history', '',
    'Each engine attempt records its start before execution and its result before a further retry. Original request digests, attempt numbers, failure classification, backoff decisions, repair outcomes and escalations survive process restart. The production HTTP route now reads repair reports from SQLite instead of a process-local map. Its existing bounded retry policy is preserved; engine-knot retains its single-attempt policy.', '',
    'Pending proposals retain a separate event history through confirmation, retry, success, cancellation, replacement and expiry. Events carry the original request digest and correlation ID; success records the artifact receipt ID when the conversation executor provides one. Proposal text is hashed rather than copied into history. Failure reasons are retained and may contain engine-supplied text. Older tokens acquire a stable digest before their transcript is scrubbed.', '',
    'Confirmation and history writes share one transaction. Failed history commits cannot leave an unrecorded new claim or cause an engine retry. Reading history cannot execute, re-arm, extend the original ten-minute window or restore expired authority. This records the existing confirmation flow; it is not a new grant mechanism or a full proof of actor/action authorization.', '',
    'Evidence: six groups of fresh-process tests cover successful repair, exhausted/interrupted retry, failed writes before effects, confirmation-to-receipt linkage, cancellation/expiry/claim rollback, and pre-journal token compatibility. Existing replacement, concurrent claim and 8,000-proposal capacity/expiry tests also passed.', '',
    '## Phase 2 — durable completion inbox', '',
    'Terminal job state and its local completion notice now commit in one SQLite transaction. A process exit before the console observer runs leaves the notice available to a new client. Reads do not acknowledge it: a lost response is redelivered with the same ID. Acknowledgement is account-bound, idempotent and persistent. FAILED and PARTIAL notices preserve their actual status; acknowledging a notice does not change or replay its job.', '',
    'An injected inbox-write failure rolls back the terminal job update. The job stays uncertain with its saved receipts available for reconciliation; it cannot claim a committed completion with a missing notice. If storage remains unavailable, neither the completion nor a recovery notice can be committed. No automatic engine replay is attempted.', '',
    'The delivery contract is **at-least-once local HTTP retrieval until explicit acknowledgement**, with stable IDs for client deduplication. It does not prove that a renderer displayed the notice or that a person heard/read it. No external message was sent.', '',
    '## Existing API additions', '',
    '| Operation | Endpoint | Contract |', '|---|---|---|',
    '| Retry history | `GET /api/productions/:jobId/history` | Ordered account-bound events; `after` cursor and `limit` 1–100. |',
    '| Confirmation history | `GET /api/productions/confirmations?conversationId=...` | Ordered proposal/confirmation outcomes; never reusable authority. |',
    '| Inbox | `GET /api/productions/notifications` | Unacknowledged notices; reading starts no engine and removes nothing. |',
    '| Acknowledge | `POST /api/productions/notifications/:noticeId/ack` | Durable acknowledgement for the bound account only. |', '',
    'Each list returns `nextAfter`. Use it to walk a page; begin a new unread-inbox scan from zero so an earlier unacknowledged notice is not accidentally skipped. Routes retain the existing local-primary guest policy; authenticated callers cannot select another account through tenant parameters. The existing job-poll response now includes the saved repair report after restart.', '',
    '## Checks and evidence', '',
    'Independent Python SQLite reads confirmed database integrity, ordered failed-then-successful attempts, stable request digests, a confirmation-to-artifact receipt link after token deletion, one durable acknowledged completion notice, and rollback of completion when notification insertion failed. The fixture rows are preserved in [the independent evidence JSON]('+str(OUT/'independent-sqlite-check.json')+').', '',
    '| Check | Result | Time | Log |', '|---|---|---:|---|']
for row in checks.values():
    p=pathlib.Path(row['log']);p=p if p.is_absolute() else ROOT/p
    lines.append(f'| {row["name"]} | {row["status"]} | {row["elapsedSeconds"]}s | [{p.name}]({p}) |')
lines += ['', 'The injected SQLite errors printed in the history-test log are expected failures asserted by the suite. They are not ignored test failures. The history suite was replayed after adding legacy-token compatibility assertions and durable fixture-location receipts.', '',
    'Reproduce all ten suites plus TypeScript with `python3 scripts/solomon-section2-pass4-checks.py`. It creates fresh profiles and records exit codes/timeouts. Optional positional suite names select a focused replay; the default runs all. This pass did not rerun real models, speech, connectors or hardware. Prior passes remain historical evidence.', '',
    '## Remaining boundaries and next work', '',
    'Still needed in these areas: reconcile effects without a committed receipt; safely continue unstarted work without replaying uncertain stages; execution cancellation; actor/action-bound grants and revocation across every route; existing-UI history/inbox/restore controls; multi-account evidence-wall isolation; notification backfill for old completed jobs and recovery notices for orphaned jobs; retention/archive policy and long-run storage sizing; full profile backup/restore and installed-package replay.', '',
    'The next two source phases should be explicit reconciliation of uncertain work, then account-isolated restoration in the existing console. Speech under sustained load and the physical audio loop remain on the wider proof list, along with memory/reasoning quality, generated artifacts, live connectors, hardware and integrated everyday sessions.', '',
    f'**51 broad acceptance tasks: {counts.get("PASS",0)} PASS and {51-counts.get("PASS",0)} unfinished**, plus five deferred package replays. '+', '.join(f'{v} {k}' for k,v in counts.items())+'. These two bounded phases do not close the full S03 or governance acceptance.', '',
    '## Complete unfinished-work list', '']
for task in plan['tasks']:
    if task['status']=='PASS':continue
    lines += [f'### {task["id"]} — {task["title"]} ({task["status"]})', '', task['workAndAcceptance'], '', 'Current evidence boundary: '+task['executionNote'], '']
lines += ['## Deferred package checks', '']
for task in plan['finalPackageReplays']:lines.append(f'- **{task["id"]} — {task["status"]}:** {task["acceptance"]}')
(ROOT/(REPORT+'.md')).write_text('\n'.join(lines)+'\n')
print(json.dumps(dict(report=REPORT+'.md',phases=result['phases'],checks=len(checks),taskCounts=counts),indent=2))
