"""Run source proofs serially, recording failures and skips separately. Never packages Solomon."""
import datetime, hashlib, json, os, pathlib, signal, subprocess, tempfile, time

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / '.test-runtime/section2-20260913'
OUT.mkdir(parents=True, exist_ok=True)
NODE = ['node', str(ROOT / 'server/node_modules/tsx/dist/cli.mjs')]
CASES = [
    ('memory-pressure-regression', 'tests/memory-pressure-guardrail/run.ts', 120, 'Injected pressure and bounded coordination'),
    ('routing-tandem-regression', 'tests/routing-tandem-harden/run.ts', 120, 'Injected eviction and routing contracts'),
    ('pending-restart', 'tests/pending-production-durability/run.ts', 180, 'Real separate processes and SQLite; injected engine effect'),
    ('production-artifact-contract', 'tests/production-artifact-contract/run.ts', 60, 'Real filesystem, synthetic engine receipts'),
    ('production-jobs', 'tests/production-jobs/run.ts', 120, 'Injected engine orchestration'),
    ('vector-reindex', 'tests/local-vector-reindex/run.ts', 120, 'Real SQLite; no model'),
    ('vector-regression', 'tests/local-vector-semantic/run.ts', 120, 'Synthetic HTTP embedding fixtures'),
    ('semantic-recall-regression', 'tests/semantic-memory-recall/run.ts', 120, 'Synthetic embeddings through real memory recall'),
    ('personality-grounded', 'tests/personality-grounded/run.ts', 120, 'Text behavior fixtures; no physical voice'),
    ('text-to-geometry', 'tests/fabrication-text-to-geometry/run.ts', 180, 'Real Manifold geometry; structured grammar'),
    ('robotics-real', 'tests/fabrication-robotics/run.ts', 300, 'Real CAD and FK/IK simulation; no hardware actuation'),
    ('godot-real', 'tests/godot-native-render/run.ts', 300, 'Real renderer and source fixture'),
    ('codegen-real', 'tests/codegen/run.ts', 360, 'Governed source generation and live model subcase; inspect explicit model verdict'),
]
results = []
for name, source, timeout, scope in CASES:
    runtime = pathlib.Path(tempfile.mkdtemp(prefix='section2-' + name + '-'))
    env = dict(os.environ, SOLOMON_RUNTIME_ROOT=str(runtime), SOLOMON_DATA_DIR=str(runtime/'data'),
               SOLOMON_SECURE_ROOT=str(runtime/'secure'), SOLOMON_ENV_PATH=str(runtime/'.env'), NODE_ENV='test')
    env['SOLOMON_FABRICATION_PY'] = str(ROOT/'desktop/build/fabrication-runtime/venv/bin/python')
    env['SOLOMON_LOCAL_CODING_MODEL'] = 'qwen2.5-coder:1.5b'
    started = datetime.datetime.now(datetime.timezone.utc).isoformat()
    at = time.monotonic()
    log = OUT/(name+'.log')
    with log.open('w') as stream:
        p = subprocess.Popen(NODE+[source], cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = p.wait(timeout=timeout)
            status = 'PASS' if code == 0 else ('NOT_RUN' if code == 2 else 'FAIL')
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL); p.wait(); code = None; status = 'TIMEOUT'
    body = log.read_text()
    # Suites sometimes return zero despite a deferred optional engine. Preserve that fact.
    if status == 'PASS' and any(marker in body for marker in ['SKIP', 'DEFERRED', 'NOT PROVEN', 'MODEL LANE FAILED']):
        status = 'PARTIAL_REVIEW_LOG'
    results.append(dict(name=name, source=source, scope=scope, status=status, exitCode=code,
                        startedAt=started, elapsedSeconds=round(time.monotonic()-at, 2),
                        log=str(log.relative_to(ROOT)), logSha256=hashlib.sha256(log.read_bytes()).hexdigest()))
    (OUT/'checks.json').write_text(json.dumps(dict(scope='Source-only; each row has its own proof boundary', results=results),indent=2))
    print(name, status, flush=True)
