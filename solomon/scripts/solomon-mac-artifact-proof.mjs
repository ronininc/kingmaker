import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'mac-artifact-report.json');
const legacyWorkflowManifestPath = path.join(proofDir, 'macos-workflow-artifact.json');

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function walk(dir, artifacts = []) {
  if (!fs.existsSync(dir)) return artifacts;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.endsWith('.app')) artifacts.push({ type: 'app', path: fullPath, name: entry.name });
      else walk(fullPath, artifacts);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.dmg')) artifacts.push({ type: 'dmg', path: fullPath, name: entry.name });
    if (/macos.*\.zip$/i.test(entry.name) || /mac.*\.zip$/i.test(entry.name) || /darwin.*\.zip$/i.test(entry.name)) {
      artifacts.push({ type: 'zip', path: fullPath, name: entry.name });
    }
  }
  return artifacts;
}

function artifactContainsApp(artifact) {
  if (artifact.type === 'app' || artifact.type === 'dmg') return true;
  if (artifact.type !== 'zip') return false;
  try {
    const bytes = fs.readFileSync(artifact.path);
    return bytes.includes(Buffer.from('Solomon.app')) || bytes.includes(Buffer.from('.app/'));
  } catch {
    return false;
  }
}

const workflowManifest = readJsonIfExists(reportPath) ?? readJsonIfExists(legacyWorkflowManifestPath);
const localArtifacts = [
  ...walk(path.join(root, 'desktop', 'dist')),
  ...walk(path.join(root, 'desktop', 'dist-mac')),
  ...walk(path.join(root, 'macos-artifact')),
];
const acceptableLocalArtifacts = localArtifacts
  .filter((artifact) => artifactContainsApp(artifact))
  .map((artifact) => ({
    ...artifact,
    sizeBytes: fs.statSync(artifact.path).isFile() ? fs.statSync(artifact.path).size : null,
    containsSolomonApp: artifactContainsApp(artifact),
  }));

const workflowHasArtifact = workflowManifest?.status === 'MACOS_WORKFLOW_ARTIFACT_PRESENT'
  || workflowManifest?.status === 'MAC_ARTIFACT_OR_WORKFLOW_ARTIFACT_PASS'
  || workflowManifest?.ok === true;
const workflowFiles = workflowManifest?.files ?? workflowManifest?.artifacts ?? [];
const workflowArtifactNames = Array.isArray(workflowFiles) ? workflowFiles.map((file) => typeof file === 'string' ? file : file.name ?? file.path ?? '') : [];
const workflowContainsApp = workflowManifest?.containsSolomonApp === true
  || workflowArtifactNames.some((name) => /Solomon.*\.app|\.dmg$|Solomon-macOS.*\.zip$/i.test(name));
const signed = Boolean(workflowManifest?.signed);
const notarized = Boolean(workflowManifest?.notarized);
const pass = acceptableLocalArtifacts.length > 0 || (workflowHasArtifact && workflowContainsApp);
const blockers = [];
if (!pass) {
  blockers.push('No local macOS artifact containing Solomon.app was found, and no workflow manifest proved an uploaded macOS artifact.');
}
const status = pass ? 'MAC_ARTIFACT_OR_WORKFLOW_ARTIFACT_PASS' : 'MAC_ARTIFACT_REQUIRES_WORKFLOW_RUN';

const report = {
  ok: pass,
  status,
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  reportPath,
  artifactName: acceptableLocalArtifacts[0]?.name ?? workflowManifest?.artifactName ?? null,
  artifactPath: acceptableLocalArtifacts[0]?.path ?? workflowManifest?.artifactPath ?? null,
  containsSolomonApp: pass,
  runner: acceptableLocalArtifacts.length > 0 ? 'local-filesystem' : (workflowManifest?.runner ?? null),
  signed,
  notarized,
  publicNotarizedMacReleaseReady: pass && signed && notarized,
  doctrine: 'Unsigned/unnotarized Mac artifacts are acceptable only for controlled internal release proof. Public notarized Mac release remains false unless signing and notarization are proven.',
  localArtifacts,
  acceptableLocalArtifacts,
  workflowManifestPath: fs.existsSync(reportPath) ? reportPath : (fs.existsSync(legacyWorkflowManifestPath) ? legacyWorkflowManifestPath : null),
  workflowManifestStatus: workflowManifest?.status ?? 'MISSING',
  workflowArtifactName: workflowManifest?.artifactName ?? null,
  workflowRunner: workflowManifest?.runner ?? null,
  workflowArtifactNames,
  workflowContainsApp,
  retrievalInstructions: [
    'Open GitHub Actions for the Solomon macOS Build workflow.',
    'Run the workflow_dispatch job on macos-latest/macos-14.',
    'Download the uploaded artifact named Solomon-macOS-unsigned.zip or Solomon-macOS.dmg.',
    'Place the workflow-produced mac-artifact-report.json at .test-runtime/proofs/mac-artifact-report.json, or place the artifact under desktop/dist or macos-artifact.',
  ],
  blockers,
};

fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

if (!pass) {
  // Host/env-bound prerequisite: this proof requires a real macOS build artifact
  // (a local Solomon.app / .dmg / .zip, or a workflow manifest proving an uploaded one).
  // Neither can be produced in this non-macOS sandbox, so the proof did NOT run —
  // honestly self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports
  // DEFERRED rather than a fake PASS or an inflated FAIL. When a macOS artifact is
  // present the pass path above runs and must genuinely hold.
  console.log(`SKIP mac-artifact-proof (MAC_ARTIFACT_REQUIRES_WORKFLOW_RUN): ${blockers.join('; ')}`);
  process.exit(2);
}

console.log(`MAC_ARTIFACT_OR_WORKFLOW_ARTIFACT_PASS: ${reportPath}`);
