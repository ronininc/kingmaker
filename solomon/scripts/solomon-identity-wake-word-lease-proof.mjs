// PROOF: a CRM's assistant name, adopted as a lease, is what Solomon answers to while docked — and only a name.
// (README Amendment IV: the wake word is identity, not function.) Runs the runtime suite (the real router over HTTP
// with the dock client's calls + the real desktop applier) and the gated real-KWS suite (the real sherpa-onnx spotter
// loads and answers to the lent name), then asserts the source invariants that keep the lease a name: it never
// writes the operator's own wake word, it imports no governance/permission code, the routes are loopback + ROOT.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const proofPath = path.join(proofDir, 'identity-wake-word-lease-proof.json');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checks = [];
function add(name, passed, details = {}) { checks.push({ name, status: passed ? 'PASS' : 'FAIL', passed, ...details }); }
const tsx = ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs'];
const runSuite = (file, timeout = 900_000) => {
  const r = spawnSync(process.execPath, [...tsx, file], { cwd: root, encoding: 'utf8', timeout, env: { ...process.env } });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { status: r.status, signal: r.signal, error: r.error?.message, passes: (out.match(/^PASS /gm) || []).length, tail: out.split('\n').filter((l) => /^(PASS|SKIP|OBSERVATIONS|identity-wake-word-lease)|Error|assert|timed out/i.test(l)).slice(-20) };
};

const leaseSrc = read('server/src/runtime/identity-lease.ts');
const identitySrc = read('server/src/runtime/assistant-identity.ts');
const routeSrc = read('server/src/routes/identity.ts');
const indexSrc = read('server/src/index.ts');
const mainSrc = read('desktop/main.mjs');
const clientSrc = read('desktop/identity-lease-client.mjs');
const packageJson = JSON.parse(read('package.json'));

// Runtime: the contract, the expiry, refusals, authority invariance, self-reference, controls, the desktop applier.
const runtime = runSuite('tests/identity-wake-word-lease/run.ts');
add('runtime suite passes all 15 checks (adopt/renew/DELETE/expiry/refusals/loopback/authority/self-reference/controls/applier/UI/wiring)', runtime.status === 0 && runtime.passes === 15, { exit: runtime.status, passes: runtime.passes, tail: runtime.tail });

// The real spotter: exit 2 is an honest skip on a host without sherpa-onnx / the model / say — reported, never a PASS.
const kws = runSuite('tests/identity-wake-word-lease/real-kws.ts');
const kwsSkipped = kws.status === 2;
add('the REAL wake spotter loads and answers to the adopted keyword (gated real-KWS suite)', kws.status === 0 && kws.passes === 7, { exit: kws.status, skipped: kwsSkipped, passes: kws.passes, tail: kws.tail });

// Short lent names on the real spotter over the spoken positive/negative corpus: the shipped keyword line against the
// plain one, fixture by fixture (the measured LIMITED line in Amendment IV). Exit 2 = honest skip, never a PASS.
const shortName = runSuite('tests/identity-wake-word-lease/short-name-kws.ts', 2_400_000);
add('short lent names: the shipped keyword line loses no positive and adds no false wake on the spoken corpus (gated)', shortName.status === 0 && shortName.passes === 1, { exit: shortName.status, skipped: shortName.status === 2, passes: shortName.passes, tail: shortName.tail });

// Source invariants: the lease is a layer and a name.
add('the lease never writes the operator\'s own wake word', !/SOLOMON_WAKE_WORD_PATH/.test(leaseSrc) && !/writeFileSync|appendFileSync/.test(identitySrc));
add('assistant identity reads the adoption first and the own phrase underneath', /const adopted = currentAdoption\(\);/.test(identitySrc) && /return resolveOwnIdentity\(env\);/.test(identitySrc));
const leaseImports = [...leaseSrc.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]).sort();
add('lease code imports no governance, auth or permission module', JSON.stringify(leaseImports) === JSON.stringify(['../../../desktop/wake-keywords.mjs', 'node:fs', 'node:path', 'node:url']), { leaseImports });
add('lease code carries no role/permission/capability/approval vocabulary', !/role|permission|scope|capabilit|approve/i.test(leaseSrc.replace(/\/\/.*$/gm, '')));
add('routes are loopback-only (direct local peer) and mounted behind ROOT', /isDirectLocalPeer\(req\)/.test(routeSrc) && /app\.use\('\/api\/identity', authSessionMiddleware, requireRoles\(\['ROOT'\]\)/.test(indexSrc));
add('/api/identity is not a guarded mutation prefix (the dock is a local process; a name is not an act)', !/'\/api\/identity'/.test(read('server/src/runtime/control-surface/authority/local-guard.ts')));
add('names are refused before adoption with the desktop\'s own keyword compiler', /buildWakeKeywordLines\(name, vocabs\)/.test(leaseSrc) && /wake_word_untokenizable/.test(leaseSrc));
add('a lease is bounded: expiry enforced on every read and capped at an hour', /if \(s\.adoption && s\.adoption\.expiresAt <= now\(\)\) \{ end\('lease_expired'\)/.test(leaseSrc) && /MAX_LEASE_S = 3600/.test(leaseSrc));
add('desktop getWakePhrase() is the active name and follows the identity stream (events, not polling)', /function getWakePhrase\(\) \{ return identityLease\.phrase\(\); \}/.test(mainSrc) && /watchIdentitySnapshots\(/.test(mainSrc) && !/setInterval/.test(clientSrc));
add('the desktop module ships in the package', packageJson.build?.files?.includes('desktop/identity-lease-client.mjs'));

// The README's Amendment IV state names this proof (the claim and its backing cannot drift apart).
const readme = read('README.md');
const amendment = readme.slice(readme.indexOf('## Amendment IV'), readme.indexOf('## Amendment V'));
add('README Amendment IV states the verified lease, its proof command, and its limits', amendment.includes('npm run solomon:identity-wake-word-lease-proof') && /LIMITED:/.test(amendment) && /NOT PROVEN:/.test(amendment));

// Self-registration.
add('proof script is registered', packageJson.scripts?.['solomon:identity-wake-word-lease-proof'] === 'node scripts/solomon-identity-wake-word-lease-proof.mjs');
add('suites are registered', packageJson.scripts?.['test:identity-wake-word-lease'] === 'node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/identity-wake-word-lease/run.ts'
  && packageJson.scripts?.['test:identity-wake-word-lease-real-kws'] === 'node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/identity-wake-word-lease/real-kws.ts'
  && packageJson.scripts?.['test:identity-wake-word-lease-short-name-kws'] === 'node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/identity-wake-word-lease/short-name-kws.ts'
  && /'\.\.\/tests\/identity-wake-word-lease\/run\.ts'/.test(read('tests/run-all.ts')));

let observations = null;
try { observations = JSON.parse(read('.test-runtime/proofs/identity-wake-word-lease-real-kws.json')).observations; } catch { /* only after a real-KWS run */ }

const failed = checks.filter((c) => !c.passed);
const report = {
  status: failed.length ? 'IDENTITY_WAKE_WORD_LEASE_FAILED' : 'IDENTITY_WAKE_WORD_LEASE_PASS',
  checkedAt: new Date().toISOString(),
  checks,
  blockers: failed.map((c) => c.name),
  // Measured, not asserted: a bare 2-token name said alone vs "Solomon, stop" on the pinned KWS model.
  observations,
};
fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ status: report.status, blockers: report.blockers, observations, checks: checks.map((c) => `${c.status} ${c.name}`) }, null, 2));
process.exitCode = failed.length ? 1 : 0;
