#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  QUARANTINE_INGESTION_TRUTH_CONTRACT,
  quarantineAndAnalyzeUpload,
  verifyAnalysisRecord,
  verifyPromotionReceipt,
} from '../../server/src/ingestion/quarantine-ingestion.js';
import { getDataRoot } from '../../server/src/utils/runtime-paths.js';

const checks: string[] = [];
function passed(name: string): void { checks.push(name); }

function assertSignedAnalysis(result: Awaited<ReturnType<typeof quarantineAndAnalyzeUpload>>, key: Buffer): void {
  assert.ok(result.analysisRecordRef.endsWith('.analysis.json'));
  assert.ok(existsSync(join(getDataRoot(), result.analysisRecordRef)));
  assert.equal(result.analysisRecord.payload.disposition, result.status);
  assert.equal(result.analysisRecord.payload.sourceSha256, result.sourceSha256);
  assert.equal(result.analysisRecord.payload.tenantId, result.tenantId);
  assert.equal(verifyAnalysisRecord(result.analysisRecord, key), true);
  const tampered = structuredClone(result.analysisRecord);
  tampered.payload.sourceSha256 = '0'.repeat(64);
  assert.equal(verifyAnalysisRecord(tampered, key), false);
  const keyIdTampered = structuredClone(result.analysisRecord);
  keyIdTampered.keyId = 'substituted-key-id';
  assert.equal(verifyAnalysisRecord(keyIdTampered, key), false);
}

async function main(): Promise<void> {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-quarantine-ingestion-'));
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  const inputDirectory = join(runtimeRoot, 'incoming');
  mkdirSync(inputDirectory, { recursive: true });
  const key = Buffer.alloc(32, 0x51);

  const cleanPng = join(inputDirectory, 'clean.png');
  writeFileSync(cleanPng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  const clean = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: cleanPng, originalFilename: 'clean.png', receiptSigningKey: key, receiptKeyId: 'test-key-1', now: () => new Date('2026-07-21T12:00:00.000Z') });
  assert.equal(clean.sourceExecuted, false);
  assert.equal(clean.externalNetworkAvailableToAnalyzer, false);
  assert.match(clean.quarantineRef, /^ingestion-quarantine\/[a-f0-9]{32}\//);
  assert.ok(existsSync(join(getDataRoot(), clean.quarantineRef)));
  assert.ok(existsSync(cleanPng), 'source is copied rather than trusted in place');
  if (platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec') && ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].some(existsSync)) {
    assert.equal(clean.status, 'PROMOTED_DERIVATIVE', 'supported macOS decoder must prove a sandboxed derivative promotion');
  }
  assertSignedAnalysis(clean, key);
  if (clean.status === 'PROMOTED_DERIVATIVE') {
    assert.ok(clean.receipt);
    assert.ok(clean.derivativeRef);
    assert.notEqual(clean.derivativeRef, clean.quarantineRef);
    assert.equal(clean.receipt.payload.tenantId, 'tenant-a');
    assert.equal(clean.receipt.payload.sourceSha256, clean.sourceSha256);
    assert.equal(clean.receipt.payload.derivativeSha256, clean.derivativeSha256);
    assert.equal(clean.receipt.payload.derivativeRef, clean.derivativeRef);
    assert.equal(clean.receipt.payload.analyzerVersion, 'quarantine-ingestion-v1');
    assert.equal(clean.receipt.payload.isolation.kernelNetworkIsolationProven, true);
    assert.equal(clean.receipt.payload.isolation.filesystemBoundaryProven, true);
    assert.ok(clean.receipt.payload.transformations.includes('METADATA_STRIPPED'));
    assert.ok(clean.receipt.payload.transformations.includes('PIXEL_LOW_BITS_QUANTIZED'));
    assert.equal(verifyPromotionReceipt(clean.receipt, key), true);
    const tampered = structuredClone(clean.receipt);
    tampered.payload.tenantId = 'tenant-b';
    assert.equal(verifyPromotionReceipt(tampered, key), false);
    const keyIdTampered = structuredClone(clean.receipt);
    keyIdTampered.keyId = 'substituted-key-id';
    assert.equal(verifyPromotionReceipt(keyIdTampered, key), false);
    assert.ok(existsSync(`${join(getDataRoot(), clean.derivativeRef)}.receipt.json`));
    assert.equal(JSON.parse(readFileSync(`${join(getDataRoot(), clean.derivativeRef)}.receipt.json`, 'utf8')).payload.sourceSha256, clean.sourceSha256);
  } else {
    assert.ok(clean.indicators.some((indicator) => ['KERNEL_ISOLATION_UNPROVEN', 'CANONICALIZER_UNAVAILABLE', 'CANONICALIZER_FAILED'].includes(indicator.code)));
    assert.equal(clean.derivativeRef, null);
    assert.equal(clean.receipt, null);
  }
  passed('source-first quarantine and derivative-only promotion');

  const activeSvgPath = join(inputDirectory, 'active.svg');
  writeFileSync(activeSvgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("https://attacker.invalid")</script></svg>');
  const activeSvg = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: activeSvgPath, originalFilename: 'active.svg', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.equal(activeSvg.status, 'QUARANTINED');
  assert.ok(activeSvg.indicators.some((indicator) => indicator.code === 'EMBEDDED_SCRIPT'));
  assert.ok(activeSvg.indicators.some((indicator) => indicator.code === 'EXTERNAL_RESOURCE_REFERENCE'));
  assert.equal(activeSvg.defensiveSignal?.signalType, 'SUSPICIOUS_UPLOAD_QUARANTINED');
  assert.equal(activeSvg.defensiveSignal?.automaticBanRecommended, false);
  assert.equal(activeSvg.defensiveSignal?.networkActionTaken, false);
  assertSignedAnalysis(activeSvg, key);
  passed('active and network-referencing content blocked with non-punitive defensive signal');

  const polyglotPath = join(inputDirectory, 'polyglot.png');
  writeFileSync(polyglotPath, Buffer.concat([readFileSync(cleanPng), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])]));
  const polyglot = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: polyglotPath, originalFilename: 'polyglot.png', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.ok(polyglot.indicators.some((indicator) => indicator.code === 'EMBEDDED_ZIP_SIGNATURE'));
  assert.ok(polyglot.indicators.some((indicator) => indicator.code === 'TRAILING_CONTAINER_PAYLOAD'));
  if (clean.status === 'PROMOTED_DERIVATIVE') {
    assert.equal(polyglot.status, 'PROMOTED_DERIVATIVE');
    assert.ok(polyglot.receipt?.payload.transformations.includes('METADATA_STRIPPED'));
    assert.ok(polyglot.receipt?.payload.transformations.some((item) => item.startsWith('DEFENSE_REPLAY_ITERATIONS_')));
  } else {
    assert.equal(polyglot.status, 'QUARANTINED');
  }
  passed('polyglot media rebuilt in sandbox or retained when isolation is unavailable');

  const archivePath = join(inputDirectory, 'payload.zip');
  writeFileSync(archivePath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
  const archive = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: archivePath, originalFilename: 'payload.zip', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.equal(archive.status, 'QUARANTINED');
  assert.ok(archive.indicators.some((indicator) => indicator.code === 'ARCHIVE_CONTENT'));
  assertSignedAnalysis(archive, key);
  passed('archive remains quarantined');

  const mismatch = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: cleanPng, originalFilename: 'disguised.jpg', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.ok(mismatch.indicators.some((indicator) => indicator.code === 'EXTENSION_MAGIC_MISMATCH'));
  assert.equal(mismatch.status, clean.status === 'PROMOTED_DERIVATIVE' ? 'PROMOTED_DERIVATIVE' : 'QUARANTINED');
  passed('extension mismatch never admits original bytes; safe derivative only');

  const executablePath = join(inputDirectory, 'payload.exe');
  writeFileSync(executablePath, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(128)]));
  const executable = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: executablePath, originalFilename: 'payload.exe', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.equal(executable.status, 'QUARANTINED');
  assert.ok(executable.indicators.some((indicator) => indicator.code === 'EXECUTABLE_CONTENT'));
  passed('executable content blocked');

  const otherTenant = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-b', sourcePath: activeSvgPath, originalFilename: 'active.svg', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.notEqual(otherTenant.quarantineRef.split('/')[1], activeSvg.quarantineRef.split('/')[1]);
  assert.equal(otherTenant.tenantId, 'tenant-b');
  passed('tenant-derived quarantine separation');

  const symlinkPath = join(inputDirectory, 'source-link.png');
  symlinkSync(cleanPng, symlinkPath);
  await assert.rejects(() => quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: symlinkPath, originalFilename: 'source-link.png', receiptSigningKey: key, receiptKeyId: 'test-key-1' }), /ELOOP|symbolic link/i);
  await assert.rejects(() => quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: cleanPng, originalFilename: 'clean.png', receiptSigningKey: 'short', receiptKeyId: 'test-key-1' }), /KEY_TOO_SHORT/);
  passed('symlink and missing signing authority fail before a disposition is issued');

  const textPath = join(inputDirectory, 'notes.txt');
  writeFileSync(textPath, 'merchant evidence\r\nhttps://example.invalid/reference\r\n');
  const textResult = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: textPath, originalFilename: 'notes.txt', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  if (platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec') && existsSync('/usr/bin/python3')) {
    assert.equal(textResult.status, 'PROMOTED_DERIVATIVE');
    assert.equal(textResult.derivativeRef?.endsWith('.txt'), true);
    assert.equal(readFileSync(join(getDataRoot(), textResult.derivativeRef!), 'utf8'), 'merchant evidence\nhttps://example.invalid/reference\n');
    assert.ok(textResult.indicators.some((indicator) => indicator.code === 'EXTERNAL_RESOURCE_REFERENCE' && indicator.severity === 'INFO'));
  }
  assertSignedAnalysis(textResult, key);
  passed('passive text normalized only by sandboxed no-network canonicalizer');

  const csvPath = join(inputDirectory, 'merchant.csv');
  writeFileSync(csvPath, 'merchant,total\nA,=2+2\n');
  const csvResult = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: csvPath, originalFilename: 'merchant.csv', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  if (csvResult.status === 'PROMOTED_DERIVATIVE') {
    assert.match(readFileSync(join(getDataRoot(), csvResult.derivativeRef!), 'utf8'), /A,'=2\+2/);
    assert.ok(csvResult.receipt?.payload.transformations.includes('SPREADSHEET_FORMULAS_NEUTRALIZED'));
  }
  assertSignedAnalysis(csvResult, key);
  passed('CSV formula cells neutralized in isolated derivative');

  const objPath = join(inputDirectory, 'shape.obj');
  writeFileSync(objPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const objResult = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: objPath, originalFilename: 'shape.obj', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  if (platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec') && existsSync('/usr/bin/python3')) assert.equal(objResult.status, 'PROMOTED_DERIVATIVE');
  assertSignedAnalysis(objResult, key);
  const referencedObjPath = join(inputDirectory, 'referenced.obj');
  writeFileSync(referencedObjPath, 'mtllib external.mtl\nv 0 0 0\n');
  const referencedObj = await quarantineAndAnalyzeUpload({ tenantId: 'tenant-a', sourcePath: referencedObjPath, originalFilename: 'referenced.obj', receiptSigningKey: key, receiptKeyId: 'test-key-1' });
  assert.equal(referencedObj.status, 'QUARANTINED');
  assert.ok(referencedObj.indicators.some((indicator) => indicator.code === 'CANONICALIZER_FAILED'));
  assertSignedAnalysis(referencedObj, key);
  passed('passive CAD normalized and external-resource CAD remains quarantined');

  assert.equal(QUARANTINE_INGESTION_TRUTH_CONTRACT.automaticExternalAction, false);
  assert.equal(QUARANTINE_INGESTION_TRUTH_CONTRACT.connectorAccess, false);
  assert.ok(QUARANTINE_INGESTION_TRUTH_CONTRACT.limitations.some((item) => /zero-day/i.test(item)));
  assert.ok(QUARANTINE_INGESTION_TRUTH_CONTRACT.limitations.some((item) => /steganographic/i.test(item)));
  passed('truth contract exposes defensive limits');

  console.log(`quarantine ingestion: ${checks.length}/${checks.length} passed`);
  for (const check of checks) console.log(`  ✓ ${check}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
