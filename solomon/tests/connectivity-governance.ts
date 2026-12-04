import {
  getConnectivityStatus,
  setInternetAccessEnabled,
  assertInternetAllowed,
} from '../server/src/runtime/internet-governance';

let failed = 0;

function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`PASS CONNECTIVITY: ${name}`);
  } else {
    failed++;
    console.error(`FAIL CONNECTIVITY: ${name} ${detail}`);
  }
}

setInternetAccessEnabled({ enabled: false, actor: 'selftest', reason: 'Verify OFF blocks outbound.' });

let blocked = false;
try {
  assertInternetAllowed('https://example.com', 'selftest external block');
} catch {
  blocked = true;
}

check('OFF blocks external outbound calls', blocked);

let localAllowed = true;
try {
  assertInternetAllowed('http://localhost:3001/api/health', 'selftest local allow');
} catch {
  localAllowed = false;
}

check('OFF still allows localhost runtime calls', localAllowed);

setInternetAccessEnabled({ enabled: true, actor: 'selftest', reason: 'Verify ON allows governed outbound.' });

let onlineAllowed = true;
try {
  assertInternetAllowed('https://example.com', 'selftest external allow');
} catch {
  onlineAllowed = false;
}

check('ON allows external outbound calls through governed gate', onlineAllowed);

const status = getConnectivityStatus();

check('status rail does not claim online use without source proof', status.statusRail.online === 'PERMISSION_ON_NO_SOURCE_PROOF');
check('mode stays LOCAL_ONLY until source proof exists', status.onlineMode === 'LOCAL_ONLY');

setInternetAccessEnabled({ enabled: false, actor: 'selftest', reason: 'Restore safe local-only default after selftest.' });

if (failed > 0) process.exit(1);

console.log('CONNECTIVITY GOVERNANCE SELFTEST: PASS');
