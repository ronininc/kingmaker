import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { getConnectivityStatus } from '../runtime/internet-governance.js';
import {
  collectProofCenterProbes,
  proofCenterProjectRoot,
  resolveProofCenterCapabilities,
  type ProofCenterCapability,
} from '../runtime/proof-center-readiness.js';

export const proofCenterRouter = Router();

function readJson(rel: string): unknown | null {
  try {
    const full = path.join(proofCenterProjectRoot(), rel);
    if (!fs.existsSync(full)) return null;
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return null;
  }
}

function exists(rel: string): boolean {
  return fs.existsSync(path.join(proofCenterProjectRoot(), rel));
}

proofCenterRouter.get('/status', (_req, res) => {
  const connectivity = getConnectivityStatus();
  const capabilities = resolveProofCenterCapabilities(collectProofCenterProbes());

  res.json({
    product: 'Solomon Governance Engine',
    surface: 'FLAGSHIP_CUSTOMER_RUNTIME',
    generatedAt: new Date().toISOString(),
    build: readJson('solomon-build.json'),
    runtimeBuild: readJson('desktop/build/runtime/solomon-build.json'),
    distribution: readJson('desktop/build/distribution-package.json'),
    status: {
      decisionConsole: capabilities.decisionConsole.status,
      merchantRuntime: capabilities.merchantRuntime.status,
      crmGeneralIntake: capabilities.crmGeneralIntake.status,
      uploadContext: capabilities.uploadContext.status,
      fabricationCore: capabilities.fabricationCore.status,
      codegenCore: capabilities.codegenCore.status,
      internetMode: connectivity.onlineMode,
      connectorStatus: connectivity.connectorStatus,
      auditLedger: capabilities.auditLedger.status,
      replay: capabilities.replay.status,
      installerExists: exists('desktop/dist/Solomon-Setup-1.0.0.exe'),
      winUnpackedExists: exists('desktop/dist/win-unpacked'),
      runtimeManifestExists: exists('desktop/build/runtime/solomon-update-manifest.json'),
      packagedManifestExists: exists('desktop/dist/win-unpacked/resources/solomon-runtime/solomon-update-manifest.json'),
    },
    // Every capability status above is derived, never asserted. This carries the derivation so a
    // reader can audit WHY a status reads the way it does instead of trusting the label.
    statusEvidence: capabilities,
    doctrine: {
      internet: connectivity.doctrine,
      access: 'Customer runtime exposes flagship workspace; destructive/system actions remain governed.',
      evidence: 'Answers must disclose uploaded context, online use, CRM use, fabrication use, and codegen use.',
      readiness: 'Capability statuses are derived from live storage probes and produced proof artifacts; anything without a real signal reports UNVERIFIED.',
    },
  });
});

proofCenterRouter.get('/export', (_req, res) => {
  const build = readJson('solomon-build.json') as any;
  const connectivity = getConnectivityStatus();
  const capabilities = resolveProofCenterCapabilities(collectProofCenterProbes());

  const line = (label: string, capability: ProofCenterCapability) =>
    `- ${label}: ${capability.status} (${capability.basis})`;

  const md = [
    '# Solomon Deployment Brief',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Build ID: ${build?.buildId ?? 'unknown'}`,
    'Runtime: FLAGSHIP_CUSTOMER_RUNTIME',
    '',
    '## Proof State',
    line('Decision Console', capabilities.decisionConsole),
    line('Merchant Runtime', capabilities.merchantRuntime),
    line('CRM / General Intake', capabilities.crmGeneralIntake),
    line('Upload Context', capabilities.uploadContext),
    line('Fabrication Core', capabilities.fabricationCore),
    line('Codegen Core', capabilities.codegenCore),
    `- Internet Mode: ${connectivity.onlineMode}`,
    `- Connector Status: ${connectivity.connectorStatus}`,
    line('Audit Ledger', capabilities.auditLedger),
    line('Replay', capabilities.replay),
    '',
    '## Readiness Doctrine',
    'Each capability above reports a derived status. UNVERIFIED means no proof artifact or runtime probe backs it — it is not a claim of failure and not a claim of readiness.',
    '',
    '## Internet Doctrine',
    connectivity.doctrine,
    '',
    '## Evidence Doctrine',
    'Solomon must disclose whether it used uploaded files, online data, CRM/customer context, fabrication, or codegen.',
    '',
  ].join('\n');

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="solomon-deployment-brief.md"');
  res.send(md);
});
