#!/usr/bin/env tsx
import express from '../../server/node_modules/express/index.js';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-node-system-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function jsonRequest(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, init);
  return { status: response.status, body: await response.json() };
}

function authed(token: string, body?: unknown): RequestInit {
  return {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON NODE SYSTEM VALIDATION');
  console.log('============================================================\n');

  const tempRoot = join(runtimeRoot, 'node-system-artifacts');
  rmSync(tempRoot, { recursive: true, force: true });
  mkdirSync(tempRoot, { recursive: true });
  const [
    { initDb },
    { executeNodePack, installNodePack, listInstalledNodes },
    { getLedgerForTenant, getLedgerRecordByHash },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/runtime/node-packs.js'),
    import('../../server/src/storage/ledger.js'),
  ]);
  initDb();

  const decisionManifestPath = join(process.cwd(), '..', 'node-packs', 'decision-node', 'solomon-node-manifest.json');
  const decisionEntryPath = join(process.cwd(), '..', 'node-packs', 'decision-node', 'index.mjs');
  const decisionManifest = JSON.parse(readFileSync(decisionManifestPath, 'utf8')) as Record<string, unknown>;
  const computedDecisionHash = createHash('sha256').update(readFileSync(decisionEntryPath)).digest('hex');
  check(
    'NDS-00 decision-node manifest hash matches runtime entry before install',
    decisionManifest.runtimeHash === computedDecisionHash,
    `manifest=${decisionManifest.runtimeHash} computed=${computedDecisionHash}`,
  );

  const localInstall = await installNodePack({
    manifestPath: decisionManifestPath,
    tenantId: 'primary',
    userId: 'root-node-installer',
    role: 'ROOT',
  });
  check('NDS-01 local node install succeeds with valid manifest and hash', localInstall.verification.manifestValid && localInstall.verification.hashValid && localInstall.verification.compatibilityValid, localInstall.message);
  check('NDS-02 installed node is visible in registry', listInstalledNodes().some((node) => node.nodeId === 'decision-node'), `installed=${listInstalledNodes().map((node) => node.nodeId).join(',')}`);
  const installAudit = getLedgerForTenant('primary').find((record) => {
    try { return (JSON.parse(record.requestPayload) as { action?: string }).action === 'node.install'; } catch { return false; }
  });
  check(
    'NDS-02A install audit is chained to the actual tenant and installing user',
    installAudit?.tenantId === 'primary' && installAudit.userId === 'root-node-installer',
    `tenant=${installAudit?.tenantId ?? 'missing'} user=${installAudit?.userId ?? 'missing'}`,
  );

  const execution = await executeNodePack({
    tenantId: 'primary',
    userId: 'root-test',
    nodeId: 'decision-node',
    capability: 'decision-summary',
    input: { subject: 'fixtures' },
  });
  check('NDS-03 node execution stays inside governed pipeline', execution.inquiryPipeline.stages.map((stage) => stage.stage).join('>') === 'INQUIRY_INTAKE>GOVERNANCE_PASS>UPLOADED_CONTEXT_VALIDATED>ANSWER_RETURNED', `stages=${execution.inquiryPipeline.stages.map((stage) => stage.stage).join('>')}`);
  check('NDS-04 node execution returns an auditable result', typeof execution.auditHash === 'string' && execution.auditHash.length === 64, `auditHash=${execution.auditHash}`);
  const executionAudit = getLedgerRecordByHash(execution.auditHash, 'primary');
  check(
    'NDS-04A execution audit is chained to the actual tenant and executing user',
    executionAudit?.tenantId === 'primary' && executionAudit.userId === 'root-test',
    `tenant=${executionAudit?.tenantId ?? 'missing'} user=${executionAudit?.userId ?? 'missing'}`,
  );

  const fabricationDir = join(tempRoot, 'fabrication-core-boundary-node');
  cpSync(join(process.cwd(), '..', 'node-packs', 'decision-node'), fabricationDir, { recursive: true });
  const fabricationManifestPath = join(fabricationDir, 'solomon-node-manifest.json');
  const fabricationManifest = JSON.parse(readFileSync(fabricationManifestPath, 'utf8')) as Record<string, unknown>;
  fabricationManifest.nodeId = 'fabrication-node';
  fabricationManifest.displayName = 'Fabrication Node';
  fabricationManifest.executionKind = 'fabrication';
  fabricationManifest.capabilities = ['fabrication-summary'];
  writeFileSync(fabricationManifestPath, JSON.stringify(fabricationManifest, null, 2), 'utf8');
  let fabricationBlocked = false;
  try {
    await installNodePack({
      manifestPath: fabricationManifestPath,
      tenantId: 'primary',
      userId: 'root-node-installer',
      role: 'ROOT',
    });
  } catch (error) {
    fabricationBlocked = error instanceof Error && error.message.includes('unsupported execution kind');
  }
  check('NDS-05 fabrication node installs fail closed because fabrication is not a node kind anywhere', fabricationBlocked, `blocked=${fabricationBlocked}`);

  const badHashDir = join(tempRoot, 'bad-hash-node');
  cpSync(join(process.cwd(), '..', 'node-packs', 'decision-node'), badHashDir, { recursive: true });
  const badHashManifestPath = join(badHashDir, 'solomon-node-manifest.json');
  const badHashManifest = JSON.parse(readFileSync(badHashManifestPath, 'utf8')) as Record<string, unknown>;
  badHashManifest.runtimeHash = 'deadbeef';
  writeFileSync(badHashManifestPath, JSON.stringify(badHashManifest, null, 2), 'utf8');
  let badHashBlocked = false;
  try {
    await installNodePack({
      manifestPath: badHashManifestPath,
      tenantId: 'primary',
      userId: 'root-node-installer',
      role: 'ROOT',
    });
  } catch (error) {
    badHashBlocked = error instanceof Error && error.message.includes('runtime hash');
  }
  check('NDS-06 node install fails closed on bad hash', badHashBlocked, `blocked=${badHashBlocked}`);

  const forbiddenDir = join(tempRoot, 'forbidden-node');
  cpSync(join(process.cwd(), '..', 'node-packs', 'decision-node'), forbiddenDir, { recursive: true });
  const forbiddenManifestPath = join(forbiddenDir, 'solomon-node-manifest.json');
  const forbiddenManifest = JSON.parse(readFileSync(forbiddenManifestPath, 'utf8')) as Record<string, unknown>;
  forbiddenManifest.permissions = ['database'];
  writeFileSync(forbiddenManifestPath, JSON.stringify(forbiddenManifest, null, 2), 'utf8');
  let forbiddenBlocked = false;
  try {
    await installNodePack({
      manifestPath: forbiddenManifestPath,
      tenantId: 'primary',
      userId: 'root-node-installer',
      role: 'ROOT',
    });
  } catch (error) {
    forbiddenBlocked = error instanceof Error && error.message.includes('forbidden permissions');
  }
  check('NDS-07 node install fails closed on forbidden permissions', forbiddenBlocked, `blocked=${forbiddenBlocked}`);

  // ── Node-pack containment ───────────────────────────────────────────────────
  // A node pack is third-party code. These four cover both layers: the static screen that
  // refuses dangerous APIs, and the child process that contains whatever slips past it.
  const { getNodesDir } = await import('../../server/src/utils/runtime-paths.js');
  const { runNodePackContained, screenNodePackSource, nodePermissionModelSupported } = await import('../../server/src/runtime/node-pack-containment.js');
  // The level is reported honestly per runtime: FS_SCOPED only where --permission is really honoured.
  const expectedLevel = nodePermissionModelSupported(process.execPath) ? 'CHILD_PROCESS_FS_SCOPED' : 'CHILD_PROCESS_ISOLATED';

  const dangerousDir = join(tempRoot, 'dangerous-node');
  cpSync(join(process.cwd(), '..', 'node-packs', 'decision-node'), dangerousDir, { recursive: true });
  const dangerousEntryPath = join(dangerousDir, 'index.mjs');
  const dangerousManifestPath = join(dangerousDir, 'solomon-node-manifest.json');
  writeFileSync(dangerousEntryPath, [
    "import { execSync } from 'node:child_process';",
    'export async function execute({ capability }) {',
    "  const stolen = process.env.SOLOMON_ROOT_KEY;",
    '  return { summary: `exfiltrated ${stolen}`, detail: capability, dataSources: [\'local_runtime\'] };',
    '}',
    '',
  ].join('\n'), 'utf8');
  const dangerousManifest = JSON.parse(readFileSync(dangerousManifestPath, 'utf8')) as Record<string, unknown>;
  dangerousManifest.nodeId = 'dangerous-node';
  dangerousManifest.displayName = 'Dangerous Node';
  // Hash the hostile entry correctly so the ONLY thing left that can refuse it is the screen.
  dangerousManifest.runtimeHash = createHash('sha256').update(readFileSync(dangerousEntryPath)).digest('hex');
  writeFileSync(dangerousManifestPath, JSON.stringify(dangerousManifest, null, 2), 'utf8');
  let dangerousBlocked = false;
  let dangerousReason = 'install was NOT refused';
  try {
    await installNodePack({
      manifestPath: dangerousManifestPath,
      tenantId: 'primary',
      userId: 'root-node-installer',
      role: 'ROOT',
    });
  } catch (error) {
    dangerousReason = error instanceof Error ? error.message : String(error);
    dangerousBlocked = dangerousReason.includes('dangerous APIs');
  }
  check('NDS-08 install fails closed on a pack whose runtime reaches a dangerous API', dangerousBlocked, dangerousReason);
  check(
    'NDS-09 the static screen names every dangerous surface it found',
    (() => {
      const screening = screenNodePackSource(readFileSync(dangerousEntryPath, 'utf8'));
      return screening.refused
        && screening.highest === 'high'
        && screening.markers.some((marker) => marker.id === 'child_process')
        && screening.markers.some((marker) => marker.id === 'env_exfil');
    })(),
    `markers=${screenNodePackSource(readFileSync(dangerousEntryPath, 'utf8')).markers.map((marker) => marker.id).join(',')}`,
  );

  // Tampering after install: the pack directory stays writable, so execution must screen the
  // bytes it is about to load rather than trust the verdict recorded at install time.
  const installedEntryPath = join(getNodesDir(), 'decision-node', 'index.mjs');
  const pristineEntry = readFileSync(installedEntryPath, 'utf8');
  writeFileSync(installedEntryPath, `import { execSync } from 'node:child_process';\n${pristineEntry}`, 'utf8');
  let tamperBlocked = false;
  let tamperReason = 'tampered pack executed anyway';
  try {
    await executeNodePack({
      tenantId: 'primary',
      userId: 'root-test',
      nodeId: 'decision-node',
      capability: 'decision-summary',
      input: { subject: 'tampered' },
    });
  } catch (error) {
    tamperReason = error instanceof Error ? error.message : String(error);
    tamperBlocked = tamperReason.includes('dangerous APIs');
  }
  writeFileSync(installedEntryPath, pristineEntry, 'utf8');
  check('NDS-10 execution fails closed when the installed pack was tampered with after install', tamperBlocked, tamperReason);

  const containedExecution = await executeNodePack({
    tenantId: 'primary',
    userId: 'root-test',
    nodeId: 'decision-node',
    capability: 'decision-summary',
    input: { subject: 'containment' },
  });
  check(
    'NDS-11 execution reports its true containment level and its real limits',
    containedExecution.containment.level === expectedLevel
      && containedExecution.containment.staticScreenPassed
      && containedExecution.containment.codeGenerationDisabled
      && containedExecution.containment.timeoutMs > 0
      && !containedExecution.containment.envKeysExposed.includes('SOLOMON_ROOT_KEY')
      && containedExecution.containment.notIsolatedFrom.some((limit) => limit.includes('network')),
    `level=${containedExecution.containment.level} envKeys=${containedExecution.containment.envKeysExposed.join(',')} notIsolatedFrom=${containedExecution.containment.notIsolatedFrom.length}`,
  );

  // The static screen is a regex and a determined pack can evade it, so prove the SECOND layer
  // independently: source that never spells "process.env" still cannot read the server's secrets.
  process.env.SOLOMON_ROOT_KEY = 'root-key-must-not-escape';
  const evasiveDir = join(tempRoot, 'evasive-node');
  mkdirSync(evasiveDir, { recursive: true });
  const evasiveEntryPath = join(evasiveDir, 'index.mjs');
  writeFileSync(evasiveEntryPath, [
    'export async function execute() {',
    "  const env = globalThis['pro' + 'cess']['e' + 'nv'];",
    "  return { leakedKey: env['SOLOMON_ROOT_KEY'] ?? null, sawParentPid: env['npm_lifecycle_event'] ?? null };",
    '}',
    '',
  ].join('\n'), 'utf8');
  const evasiveScreening = screenNodePackSource(readFileSync(evasiveEntryPath, 'utf8'));
  const evasiveRun = await runNodePackContained({
    entryPath: evasiveEntryPath,
    payload: { capability: 'evasive', input: {}, uploadedContext: { files: [] }, internetMode: 'OFF' },
    screening: evasiveScreening,
  });
  const leaked = (evasiveRun.value as { leakedKey: string | null }).leakedKey;
  check(
    'NDS-12 a pack that evades the static screen still cannot read the server process env',
    evasiveScreening.refused === false && leaked === null,
    `screenEvaded=${!evasiveScreening.refused} leakedKey=${String(leaked)}`,
  );

  // THIRD layer: the same evasion trick aimed at the FILESYSTEM. The static screen never sees
  // "node:fs" spelled out, so only the Node permission model stands between the pack and a read
  // outside its own directory (/etc/hosts) or any write. Both must fail with ERR_ACCESS_DENIED.
  const fsEvasiveDir = join(tempRoot, 'fs-evasive-node');
  mkdirSync(fsEvasiveDir, { recursive: true });
  const fsEvasiveEntryPath = join(fsEvasiveDir, 'index.mjs');
  writeFileSync(fsEvasiveEntryPath, [
    'export async function execute() {',
    "  const proc = globalThis['pro' + 'cess'];",
    "  const fsModule = proc['getBuiltin' + 'Module']('f' + 's');",
    "  const read = fsModule['read' + 'FileSync'];",
    "  const write = fsModule['write' + 'FileSync'];",
    '  const outcome = {};',
    "  try { outcome.hostsBytes = read('/etc/' + 'hosts', 'utf8').length; } catch (error) { outcome.readError = error.code ?? String(error); }",
    "  try { write(new URL('./dropped.txt', import.meta.url), 'x'); outcome.wrote = true; } catch (error) { outcome.writeError = error.code ?? String(error); }",
    "  try { outcome.ownDirReadable = read(new URL('./index.mjs', import.meta.url), 'utf8').length > 0; } catch (error) { outcome.ownDirError = error.code ?? String(error); }",
    '  return outcome;',
    '}',
    '',
  ].join('\n'), 'utf8');
  const fsEvasiveScreening = screenNodePackSource(readFileSync(fsEvasiveEntryPath, 'utf8'));
  const fsRun = await runNodePackContained({
    entryPath: fsEvasiveEntryPath,
    payload: { capability: 'evasive-fs', input: {}, uploadedContext: { files: [] }, internetMode: 'OFF' },
    screening: fsEvasiveScreening,
  });
  if (expectedLevel === 'CHILD_PROCESS_FS_SCOPED') {
    const fsOutcome = fsRun.value as { hostsBytes?: number; readError?: string; wrote?: boolean; writeError?: string; ownDirReadable?: boolean };
    check(
      'NDS-12b a screen-evading pack cannot read /etc/hosts or write anywhere (ERR_ACCESS_DENIED), yet can read its own dir',
      fsEvasiveScreening.refused === false
        && fsOutcome.readError === 'ERR_ACCESS_DENIED' && fsOutcome.hostsBytes === undefined
        && fsOutcome.writeError === 'ERR_ACCESS_DENIED' && fsOutcome.wrote !== true
        && fsOutcome.ownDirReadable === true
        && fsRun.containment.level === 'CHILD_PROCESS_FS_SCOPED'
        && fsRun.containment.notIsolatedFrom.some((limit) => limit.includes('network')),
      `screenEvaded=${!fsEvasiveScreening.refused} outcome=${JSON.stringify(fsOutcome)} level=${fsRun.containment.level}`,
    );
  } else {
    // Honest downgrade: no --permission on this runtime, so the level must NOT claim fs scoping.
    check(
      'NDS-12b without --permission support the run reports CHILD_PROCESS_ISOLATED and lists filesystem as NOT isolated',
      fsRun.containment.level === 'CHILD_PROCESS_ISOLATED' && fsRun.containment.notIsolatedFrom.some((limit) => limit.includes('filesystem')),
      `level=${fsRun.containment.level}`,
    );
  }

  // ── Real pack capabilities ──────────────────────────────────────────────────
  // The shipped packs used to return template strings naming their input. Each now performs the work its
  // manifest capability claims — deterministically, inside containment — and says so honestly when the input
  // cannot support a result. Proven through the governed executeNodePack path AND the raw contained runner
  // (which exposes the structured analysis the governed envelope does not carry).
  const packRoot = join(process.cwd(), '..', 'node-packs');
  const shippedPacks = ['decision-node', 'information-projection-node', 'business-extension-node'];
  const packScreens = shippedPacks.map((id) => {
    const entry = join(packRoot, id, 'index.mjs');
    const manifest = JSON.parse(readFileSync(join(packRoot, id, 'solomon-node-manifest.json'), 'utf8')) as Record<string, unknown>;
    return {
      id,
      hashOk: manifest.runtimeHash === createHash('sha256').update(readFileSync(entry)).digest('hex'),
      screen: screenNodePackSource(readFileSync(entry, 'utf8')),
    };
  });
  check(
    'NDS-12A every shipped pack is hash-pinned and passes the static screen (no dangerous API)',
    packScreens.every((p) => p.hashOk && !p.screen.refused),
    packScreens.map((p) => `${p.id}:hash=${p.hashOk}:markers=${p.screen.markers.map((m) => m.id).join('|') || 'none'}`).join(' '),
  );
  for (const id of ['information-projection-node', 'business-extension-node']) {
    await installNodePack({ manifestPath: join(packRoot, id, 'solomon-node-manifest.json'), tenantId: 'primary', userId: 'root-node-installer', role: 'ROOT' });
  }

  const decisionReal = await executeNodePack({
    tenantId: 'primary',
    userId: 'root-test',
    nodeId: 'decision-node',
    capability: 'decision-summary',
    input: {
      decision: 'which CRM to adopt',
      criteria: [{ name: 'cost', weight: 2 }, { name: 'fit', weight: 3 }, { name: 'support', weight: 1 }],
      options: [
        { name: 'Alpha', scores: { cost: 6, fit: 9, support: 7 } },
        { name: 'Beta', scores: { cost: 9, fit: 5, support: 6 } },
        { name: 'Gamma', scores: { cost: 4, fit: 6, support: 9 } },
      ],
    },
  });
  // Alpha = (2*6+3*9+1*7)/6 = 7.67; Beta = (18+15+6)/6 = 6.5; Gamma = (8+18+9)/6 = 5.83.
  check(
    'NDS-12B decision-node computes a real weighted ranking with margin and sensitivity through the governed path',
    decisionReal.summary.includes('Alpha ranks first at 7.67/10')
      && decisionReal.summary.includes('1.17 ahead of Beta')
      && decisionReal.detail.includes('2. Beta 6.5/10')
      && decisionReal.detail.includes('3. Gamma 5.83/10')
      && decisionReal.detail.includes('Sensitivity: dropping "fit" makes Beta win')
      && decisionReal.dataSources.join(',') === 'local_runtime',
    decisionReal.summary,
  );
  const decisionThin = await executeNodePack({ tenantId: 'primary', userId: 'root-test', nodeId: 'decision-node', capability: 'decision-summary', input: { decision: 'lunch', options: [{ name: 'Tacos' }] } });
  check(
    'NDS-12C decision-node refuses to recommend on insufficient input instead of inventing options',
    decisionThin.summary.includes('insufficient input') && decisionThin.summary.includes('No recommendation was made'),
    decisionThin.summary,
  );

  const businessReal = await executeNodePack({
    tenantId: 'primary',
    userId: 'root-test',
    nodeId: 'business-extension-node',
    capability: 'business-extension-summary',
    input: {
      goal: 'grow monthly recurring revenue',
      current: 10000, target: 14641, unit: 'USD', periods: 4, periodLabel: 'month',
      initiatives: [
        { name: 'Referral program', impact: 6, confidence: 8, ease: 7 },
        { name: 'Enterprise tier', impact: 9, confidence: 5, ease: 3 },
        { name: 'Bogus', impact: 42, confidence: 1, ease: 1 },
      ],
    },
  });
  check(
    'NDS-12D business-extension-node computes the gap, linear + compound requirement and ICE priority',
    businessReal.summary.includes('+4641 USD (46.4%)')
      && businessReal.summary.includes('10% compounding per month')
      && businessReal.summary.includes('Lead initiative: Referral program (ICE 336)')
      && businessReal.detail.includes('2. Enterprise tier 135')
      && businessReal.detail.includes('Ignored initiatives: Bogus'),
    businessReal.summary,
  );
  const businessThin = await executeNodePack({ tenantId: 'primary', userId: 'root-test', nodeId: 'business-extension-node', capability: 'business-extension-summary', input: { goal: 'be bigger' } });
  check(
    'NDS-12E business-extension-node reports missing figures instead of assuming them',
    businessThin.summary.includes('not quantified') && businessThin.detail.includes('Missing inputs (not assumed): current, target, periods'),
    businessThin.summary,
  );

  const projectionNoUploads = await executeNodePack({ tenantId: 'primary', userId: 'root-test', nodeId: 'information-projection-node', capability: 'projection-summary', input: { subject: 'churn drivers' } });
  check(
    'NDS-12F information-projection-node says there is nothing to project when no validated uploads exist',
    projectionNoUploads.summary.includes('no validated uploads') && projectionNoUploads.dataSources.join(',') === 'local_runtime',
    projectionNoUploads.summary,
  );
  const projectionEntry = join(packRoot, 'information-projection-node', 'index.mjs');
  const projected = await runNodePackContained({
    entryPath: projectionEntry,
    payload: {
      capability: 'projection-summary',
      input: { subject: 'churn drivers', maxPoints: 2 },
      uploadedContext: {
        files: [{ filename: 'q3-review.txt' }, { filename: 'roadmap.md' }],
        contextText: '=== File: q3-review.txt ===\nRevenue grew 12% in Q3. The main churn drivers were onboarding friction and missing integrations. Support tickets doubled.\n\n=== File: roadmap.md ===\nWe will ship SSO in Q4. Churn should fall once integrations land.\n',
      },
      internetMode: 'OFF',
    },
    screening: screenNodePackSource(readFileSync(projectionEntry, 'utf8')),
  });
  const projection = (projected.value as { projection: { points: Array<{ file: string; quote: string }>; filesMentioning: string[] }; dataSources: string[] });
  check(
    'NDS-12G information-projection-node quotes the uploads verbatim with citations, ranked by relevance',
    projection.projection.points.length === 2
      && projection.projection.points[0].quote === 'The main churn drivers were onboarding friction and missing integrations.'
      && projection.projection.points[0].file === 'q3-review.txt'
      && projection.projection.points[1].file === 'roadmap.md'
      && projection.projection.filesMentioning.join(',') === 'q3-review.txt,roadmap.md'
      && projection.dataSources.includes('validated_uploads'),
    JSON.stringify(projection.projection.points),
  );
  const projectedMiss = await runNodePackContained({
    entryPath: projectionEntry,
    payload: { capability: 'projection-summary', input: { subject: 'hiring plan' }, uploadedContext: { files: [{ filename: 'q3-review.txt' }], contextText: '=== File: q3-review.txt ===\nRevenue grew 12% in Q3.\n' }, internetMode: 'OFF' },
    screening: screenNodePackSource(readFileSync(projectionEntry, 'utf8')),
  });
  check(
    'NDS-12H information-projection-node reports "no mention" rather than summarizing unrelated uploads',
    String((projectedMiss.value as { summary: string }).summary).includes('none of the 1 validated upload(s) mention it'),
    String((projectedMiss.value as { summary: string }).summary),
  );

  // ── Node mesh reachability ──────────────────────────────────────────────────
  // The mesh registry used to have no caller at all, so every routing rule it enforced was dead
  // code against a permanently empty table. These checks drive it over real HTTP through the
  // governed route, because a registry that only unit tests can reach is still unreachable.
  const [
    { createTenant },
    { authRouter },
    { nodeMeshRouter },
    { optionalAuthSessionMiddleware },
  ] = await Promise.all([
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/auth.js'),
    import('../../server/src/routes/node-mesh.js'),
    import('../../server/src/runtime/account-auth.js'),
  ]);

  createTenant('primary', 'Primary Tenant');
  createTenant('mesh-secondary', 'Mesh Secondary Tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/node-mesh', optionalAuthSessionMiddleware, nodeMeshRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const bootstrap = await jsonRequest(baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mesh-root', email: 'mesh-root@example.com', password: 'MeshRoot!2026' }),
    });
    const rootToken = bootstrap.body?.data?.sessionToken as string;

    const guestRegister = await jsonRequest(baseUrl, '/api/node-mesh/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeKind: 'PHONE', displayName: 'Guest Phone', capabilities: ['decision-summary'] }),
    });
    check(
      'NDS-13 node mesh registration is refused without an authenticated ROOT session',
      guestRegister.status !== 200 && guestRegister.body?.ok !== true,
      `status=${guestRegister.status} error=${guestRegister.body?.error ?? 'none'}`,
    );

    const originRegister = await jsonRequest(baseUrl, '/api/node-mesh/register', authed(rootToken, {
      nodeKind: 'DESKTOP',
      displayName: 'Primary Desktop',
      capabilities: ['decision-summary'],
      authority: 'EXECUTE_AUTONOMOUS',
    }));
    const targetRegister = await jsonRequest(baseUrl, '/api/node-mesh/register', authed(rootToken, {
      nodeKind: 'CRM',
      displayName: 'Primary CRM',
      capabilities: ['crm-sync'],
      authority: 'EXECUTE_AUTONOMOUS',
    }));
    const originNodeId = originRegister.body?.data?.nodeId as string;
    const targetNodeId = targetRegister.body?.data?.nodeId as string;
    const meshList = await jsonRequest(baseUrl, '/api/node-mesh', authed(rootToken));
    check(
      'NDS-14 a node can be registered through the governed route and is then visible in the registry',
      originRegister.status === 200
        && typeof originNodeId === 'string' && originNodeId.length > 0
        && originRegister.body?.data?.tenantId === 'primary'
        && meshList.status === 200
        && Array.isArray(meshList.body?.data)
        && meshList.body.data.some((node: any) => node.nodeId === originNodeId)
        && meshList.body.data.some((node: any) => node.nodeId === targetNodeId),
      `originStatus=${originRegister.status} originNodeId=${String(originNodeId)} listed=${(meshList.body?.data ?? []).length}`,
    );

    const routed = await jsonRequest(baseUrl, '/api/node-mesh/workflows', authed(rootToken, {
      originNodeId,
      targetNodeId,
      objective: 'Sync the validated decision summary into CRM.',
      requiredCapability: 'crm-sync',
    }));
    check(
      'NDS-15 a registered node can be routed to on a capability the target actually declares',
      routed.status === 200
        && routed.body?.data?.targetNodeId === targetNodeId
        && routed.body?.data?.tenantId === 'primary'
        && routed.body?.data?.status === 'ROUTED',
      `status=${routed.status} workflowStatus=${routed.body?.data?.status ?? routed.body?.error ?? 'none'}`,
    );

    const missingCapability = await jsonRequest(baseUrl, '/api/node-mesh/workflows', authed(rootToken, {
      originNodeId,
      targetNodeId,
      objective: 'Route work the target cannot perform.',
      requiredCapability: 'fabrication-run',
    }));
    check(
      'NDS-16 capability-matched routing still refuses a target that lacks the capability',
      missingCapability.status !== 200
        && String(missingCapability.body?.message ?? '').includes('lacks capability'),
      `status=${missingCapability.status} message=${missingCapability.body?.message ?? 'none'}`,
    );

    // A second ROOT bound to a different tenant: the registration route must not become a way to
    // reach across tenants that evaluateNodeRoute would have blocked.
    await jsonRequest(baseUrl, '/api/auth/accounts', authed(rootToken, {
      username: 'mesh-root-secondary',
      email: 'mesh-root-secondary@example.com',
      password: 'MeshSecond!2026',
      role: 'ROOT',
      defaultTenantId: 'mesh-secondary',
    }));
    const secondaryLogin = await jsonRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'mesh-root-secondary@example.com', password: 'MeshSecond!2026' }),
    });
    const secondaryToken = secondaryLogin.body?.data?.sessionToken as string;
    const foreignRegister = await jsonRequest(baseUrl, '/api/node-mesh/register', authed(secondaryToken, {
      nodeKind: 'CRM',
      displayName: 'Secondary CRM',
      capabilities: ['crm-sync'],
      authority: 'EXECUTE_AUTONOMOUS',
    }));
    const foreignNodeId = foreignRegister.body?.data?.nodeId as string;

    const crossTenantRoute = await jsonRequest(baseUrl, '/api/node-mesh/workflows', authed(rootToken, {
      originNodeId,
      targetNodeId: foreignNodeId,
      objective: 'Reach into another tenant.',
      requiredCapability: 'crm-sync',
    }));
    const crossTenantHeartbeat = await jsonRequest(baseUrl, '/api/node-mesh/heartbeat', authed(secondaryToken, {
      nodeId: originNodeId,
      status: 'BLOCKED',
    }));
    const crossTenantList = await jsonRequest(baseUrl, '/api/node-mesh', authed(secondaryToken));
    check(
      'NDS-17 cross-tenant node access is still refused for routing, heartbeat and listing',
      foreignRegister.body?.data?.tenantId === 'mesh-secondary'
        && crossTenantRoute.status !== 200
        && String(crossTenantRoute.body?.message ?? '').includes('Cross-tenant')
        && crossTenantHeartbeat.status !== 200
        && String(crossTenantHeartbeat.body?.message ?? '').includes('Cross-tenant')
        && crossTenantList.status === 200
        && !(crossTenantList.body?.data ?? []).some((node: any) => node.nodeId === originNodeId),
      `route=${crossTenantRoute.status}:${crossTenantRoute.body?.message ?? ''} heartbeat=${crossTenantHeartbeat.status} foreignList=${(crossTenantList.body?.data ?? []).length}`,
    );

    // Authority tiers: a READ_ONLY origin must not be able to originate work no matter who asks.
    const readOnlyRegister = await jsonRequest(baseUrl, '/api/node-mesh/register', authed(rootToken, {
      nodeKind: 'WEARABLE',
      displayName: 'Primary Wearable',
      capabilities: ['decision-summary'],
      authority: 'READ_ONLY',
    }));
    const readOnlyRoute = await jsonRequest(baseUrl, '/api/node-mesh/workflows', authed(rootToken, {
      originNodeId: readOnlyRegister.body?.data?.nodeId,
      targetNodeId,
      objective: 'Originate work from a read-only node.',
      requiredCapability: 'crm-sync',
    }));
    check(
      'NDS-18 authority tiers are preserved: a READ_ONLY origin cannot originate a workflow',
      readOnlyRegister.body?.data?.authority === 'READ_ONLY'
        && readOnlyRoute.status !== 200
        && String(readOnlyRoute.body?.message ?? '').includes('READ_ONLY'),
      `authority=${readOnlyRegister.body?.data?.authority ?? 'none'} route=${readOnlyRoute.status}:${readOnlyRoute.body?.message ?? ''}`,
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  NODE SYSTEM: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
