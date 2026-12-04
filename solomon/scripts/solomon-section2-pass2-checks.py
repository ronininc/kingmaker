"""Reproduce the second-pass source checks in isolated profiles; never package Solomon."""
import datetime, json, os, pathlib, signal, subprocess, tempfile, time
ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = pathlib.Path(os.environ.get('SOLOMON_PROOF_DIR', str(ROOT / '.test-runtime' / ('section2-pass2-replay-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S')))))
OUT.mkdir(parents=True, exist_ok=True)
SUITES = [
    ('production-job-durability', 'run.ts'), ('heavy-job-admission', 'run.ts'),
    ('kokoro-resident-lifecycle', 'run.mjs'), ('engine-knot', 'run.ts'),
    ('production-jobs', 'run.ts'), ('engine-self-repair', 'run.ts'),
    ('memory-pressure-guardrail', 'run.ts'), ('heavy-slot-manager', 'run.ts'),
    ('semantic-memory-recall', 'run.ts'), ('local-vector-reindex', 'run.ts'),
    ('production-artifact-contract', 'run.ts'),
]
rows = []
def run(name, command, cwd, timeout=180):
    runtime = tempfile.mkdtemp(prefix='section2-pass2-')
    env = dict(os.environ, SOLOMON_RUNTIME_ROOT=runtime, SOLOMON_DATA_DIR=runtime+'/data',
               SOLOMON_SECURE_ROOT=runtime+'/secure', SOLOMON_ENV_PATH=runtime+'/.env', NODE_ENV='test')
    start = time.monotonic()
    with (OUT/(name+'.log')).open('w') as log:
        proc = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = proc.wait(timeout=timeout)
            status = 'PASS' if code == 0 else 'SKIP' if code == 2 else 'FAIL'
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL); proc.wait(); code = None; status = 'TIMEOUT'
    rows.append(dict(name=name, command=command, cwd=str(cwd), status=status, exitCode=code,
                     elapsedSeconds=round(time.monotonic()-start, 2), log=str(OUT/(name+'.log'))))
    (OUT/'checks.json').write_text(json.dumps(rows, indent=2))
    print(name, status, flush=True)
for name, entry in SUITES:
    run(name, ['node', str(ROOT/'server/node_modules/tsx/dist/cli.mjs'), str(ROOT/'tests'/name/entry)], ROOT)
run('typecheck', ['node', '--max-old-space-size=2048', 'node_modules/typescript/bin/tsc', '--noEmit'], ROOT/'server', 300)
raise SystemExit(0 if all(row['status']=='PASS' for row in rows) else 1)
