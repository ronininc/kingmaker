import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'final-release-report.json');

function readProof(relativePath, passStatus) {
  const fullPath = path.join(root, relativePath);
  if (!fs.existsSync(fullPath)) {
    return { present: false, pass: false, status: 'MISSING', path: fullPath, blocker: 'proof missing' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    return {
      present: true,
      pass: parsed.status === passStatus,
      status: parsed.status ?? 'UNKNOWN',
      path: fullPath,
      parsed,
      blocker: parsed.blocker ?? parsed.proofGap ?? (Array.isArray(parsed.blockers) ? parsed.blockers.join('; ') : ''),
    };
  } catch (error) {
    return { present: true, pass: false, status: 'UNREADABLE', path: fullPath, blocker: error.message };
  }
}

function npmAuditPass() {
  const result = spawnSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/c', 'npm', 'audit', '--json'] : ['audit', '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = result.stdout || result.stderr || '{}';
  try {
    const parsed = JSON.parse(output);
    const vulns = parsed.metadata?.vulnerabilities ?? {};
    const total = Number(vulns.total ?? 0);
    return { pass: total === 0, status: total === 0 ? 'ROOT_AUDIT_PASS' : 'ROOT_AUDIT_BLOCKED', vulnerabilities: vulns };
  } catch (error) {
    return { pass: false, status: 'ROOT_AUDIT_UNKNOWN', blocker: error.message };
  }
}

function listMacArtifacts() {
  const roots = [path.join(root, 'desktop', 'dist'), path.join(root, 'desktop', 'dist-mac')];
  const artifacts = [];
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name.endsWith('.app')) artifacts.push(fullPath);
      if (entry.isFile() && (entry.name.endsWith('.dmg') || /mac.*\.zip$/i.test(entry.name) || /darwin.*\.zip$/i.test(entry.name))) artifacts.push(fullPath);
    }
  }
  return artifacts;
}

function checkDeploymentProof(report, names) {
  if (!report.pass) return false;
  const checks = Array.isArray(report.parsed?.checks) ? report.parsed.checks : [];
  return names.every((name) => checks.some((check) => check.name === name && check.passed === true));
}

const windowsInstaller = path.join(root, 'desktop', 'dist', 'Solomon-Setup-1.0.0.exe');
const windowsUnpackedExe = path.join(root, 'desktop', 'dist', 'win-unpacked', 'Solomon.exe');
const windowsPackagePass = fs.existsSync(windowsInstaller) && fs.existsSync(windowsUnpackedExe);
const cleanInstall = readProof('.test-runtime/proofs/clean-install-report.json', 'CLEAN_INSTALL_PASS');
const deployment = readProof('.test-runtime/proofs/deployment-runtime-proof.json', 'DEPLOYMENT_RUNTIME_PROOF_PASS');
const shortcut = readProof('.test-runtime/proofs/windows-shortcut-verification-report.json', 'WINDOWS_SHORTCUT_VERIFICATION_PASS');
const branding = readProof('.test-runtime/proofs/installer-branding-report.json', 'INSTALLER_BRANDING_PASS');
const internet = readProof('.test-runtime/proofs/internet-fetch-proof.json', 'INTERNET_READY');
const uiQa = readProof('.test-runtime/proofs/ui-visual-qa-report.json', 'UI_VISUAL_QA_PASS');
const voice = readProof('.test-runtime/proofs/voice-hardware-qa-report.json', 'VOICE_MANUAL_QA_PASS');
const soak = readProof('.test-runtime/proofs/governance-soak-report.json', 'GOVERNANCE_SOAK_PASS');
const rootAudit = npmAuditPass();
const macArtifacts = listMacArtifacts();
const macWorkflowArtifact = readProof('.test-runtime/proofs/mac-artifact-report.json', 'MAC_ARTIFACT_OR_WORKFLOW_ARTIFACT_PASS');
const signingReadiness = readProof('.test-runtime/proofs/signing-readiness-proof.json', 'SIGNED_RELEASE_READY');
const publicSaasReadiness = readProof('.test-runtime/proofs/public-saas-readiness-proof.json', 'PUBLIC_SAAS_READY');
const loopbackExposure = readProof('.test-runtime/proofs/loopback-exposure-proof.json', 'LOOPBACK_EXPOSURE_PASS');
const soakMinutes = Number(soak.parsed?.requested?.durationMinutes ?? 0);
const soakPass = soak.pass && soakMinutes >= 120 && (soak.parsed?.blockers ?? []).length === 0;
const crmPass = checkDeploymentProof(deployment, ['CRM create customer', 'CRM update customer', 'CRM queue add/update', 'CRM restart persistence']);
const decisionContractPass = checkDeploymentProof(deployment, ['restaurant decision governed path', 'output contract validation']);
const macPass = macArtifacts.length > 0 || macWorkflowArtifact.pass;
const macSigned = Boolean(macWorkflowArtifact.parsed?.signed) || false;
const macNotarized = Boolean(macWorkflowArtifact.parsed?.notarized) || false;
const signedReleaseReady = signingReadiness.pass
  && signingReadiness.parsed?.signedReleaseReady === true
  && signingReadiness.parsed?.windowsSignatureVerified === true
  && signingReadiness.parsed?.macSignatureVerified === true
  && signingReadiness.parsed?.macNotarizationVerified === true;
const publicSaasReady = publicSaasReadiness.pass && publicSaasReadiness.parsed?.publicSaasReady === true;
const localCustomerReleaseReady = windowsPackagePass
  && cleanInstall.pass
  && deployment.pass
  && shortcut.pass
  && branding.pass
  && loopbackExposure.pass;
const macInternalUnsignedDeploymentReady = macPass && macNotarized === false;

const gates = [
  { id: 'WINDOWS_PACKAGE_PASS', pass: windowsPackagePass, detail: `${windowsInstaller}; ${windowsUnpackedExe}` },
  { id: 'CLEAN_INSTALL_PASS', pass: cleanInstall.pass, detail: cleanInstall.status },
  { id: 'DEPLOYMENT_RUNTIME_PROOF_PASS', pass: deployment.pass, detail: deployment.status },
  { id: 'SHORTCUT_VERIFIED', pass: shortcut.pass, detail: shortcut.status },
  { id: 'BRANDING_VERIFIED', pass: branding.pass, detail: branding.status },
  { id: 'INTERNET_PROOF_PASS', pass: internet.pass, detail: internet.status },
  { id: 'UI_VISUAL_QA_PASS', pass: uiQa.pass, detail: uiQa.status },
  { id: 'CRM_PASS', pass: crmPass, detail: 'deployment runtime CRM create/update/queue/restart checks' },
  { id: 'DECISION_CONTRACTS_PASS', pass: decisionContractPass, detail: 'restaurant decision and output contract deployment checks' },
  { id: 'SOAK_120_MIN_PASS', pass: soakPass, detail: `${soak.status}; durationMinutes=${soakMinutes}` },
  { id: 'MAC_ARTIFACT_OR_WORKFLOW_ARTIFACT_PASS', pass: macPass, detail: macArtifacts.length > 0 ? macArtifacts.join('; ') : macWorkflowArtifact.status },
  { id: 'VOICE_MANUAL_QA_PASS', pass: voice.pass, detail: voice.status },
  { id: 'ROOT_AUDIT_PASS_OR_ACCEPTED', pass: rootAudit.pass, detail: rootAudit.status },
  { id: 'SIGNING_READINESS_PROOF_PRESENT', pass: signingReadiness.present, detail: signingReadiness.status },
  { id: 'LOOPBACK_EXPOSURE_PASS', pass: loopbackExposure.pass, detail: loopbackExposure.status },
  { id: 'PUBLIC_SAAS_READINESS_PROOF_PRESENT', pass: publicSaasReadiness.present, detail: publicSaasReadiness.status },
];

const blockers = gates.filter((gate) => !gate.pass).map((gate) => `${gate.id}: ${gate.detail}`);
const controlledReleaseReady = blockers.length === 0;
const signedCustomerReleaseReady = controlledReleaseReady && signedReleaseReady && macSigned && macNotarized;
const publicMassMarketReleaseReady = signedCustomerReleaseReady && publicSaasReady;
const report = {
  status: controlledReleaseReady ? 'CONTROLLED_RELEASE_READY' : 'FINAL_RELEASE_BLOCKED',
  releaseClass: controlledReleaseReady
    ? (signedCustomerReleaseReady ? 'SIGNED_CUSTOMER_RELEASE' : 'LOCAL_CONTROLLED_UNSIGNED_TEST')
    : 'BLOCKED',
  finalReleaseReady: publicMassMarketReleaseReady,
  controlledReleaseReady,
  localCustomerReleaseReady,
  windowsControlledDeploymentReady: localCustomerReleaseReady,
  signedReleaseReady,
  signedCustomerReleaseReady,
  publicSaasReady,
  macInternalUnsignedDeploymentReady,
  publicNotarizedMacReleaseReady: signedCustomerReleaseReady,
  publicMassMarketReleaseReady,
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  reportPath,
  doctrine: 'This report separates local controlled release readiness from signed customer and public SaaS readiness. CONTROLLED_RELEASE_READY may cover an unsigned loopback-only local test artifact. FINAL_RELEASE_READY remains false unless signing, notarization, public SaaS, and all controlled-release gates pass.',
  windowsInstaller,
  windowsUnpackedExe,
  macArtifacts,
  macSigned,
  macNotarized,
  signingReadinessStatus: signingReadiness.status,
  publicSaasReadinessStatus: publicSaasReadiness.status,
  loopbackExposureStatus: loopbackExposure.status,
  gates,
  blockers,
  rootAudit,
};

fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

if (blockers.length > 0) {
  console.log(`FINAL_RELEASE_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`CONTROLLED_RELEASE_READY: ${reportPath}`);
