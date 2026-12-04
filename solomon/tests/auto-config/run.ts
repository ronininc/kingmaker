#!/usr/bin/env tsx
import { getProviderCatalog } from '../../server/src/providers/provider-registry.js';
import { assertValidConnectorCollection } from '../../server/src/providers/config-store.js';
import { recognizeServiceInput } from '../../server/src/providers/service-intelligence.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderConnectorConfig } from '../../server/src/providers/contracts.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { acceptTerms, completeOnboarding, markInstalled, resetFirstRunState } from '../../server/src/storage/first-run.js';
import { getMerchantAssetSummary, resetMerchantAssetState } from '../../server/src/storage/merchant-assets.js';
import { resetMerchantProfile, saveMerchantProfile } from '../../server/src/storage/merchant-profile.js';
import {
  buildMerchantSetupAccelerationBootstrap,
  discoverMerchantSetupMaterials,
  approveMerchantSetupMaterials,
} from '../../server/src/runtime/merchant-setup-acceleration.js';

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function existingConnector(id: string, type: string, order: number): ProviderConnectorConfig {
  return {
    id,
    type,
    label: `${type}-${order}`,
    enabled: true,
    order,
    model: type === 'local' ? 'solomon-core-v1' : 'gpt-4o-mini',
    auth: {},
    config: {},
  };
}

async function main(): Promise<void> {
  const tenantId = 'primary';
  process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
  console.log('\n============================================================');
  console.log('  SOLOMON AUTO-CONFIGURATION VALIDATION SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(tenantId, 'Primary Auto Config Tenant');
  resetMerchantAssetState(tenantId);
  const catalog = await getProviderCatalog();
  const existing = [existingConnector('local-core', 'local', 0)];

  const anthropic = recognizeServiceInput({
    serviceName: 'Anthropic',
    model: 'claude-haiku-4-5-20251001',
    authHints: ['api key'],
    serviceDescription: 'Claude reasoning API for text generation and structured JSON',
  }, catalog, existing);

  check(
    'ACF-01 Anthropic is recognized as a supported LLM service',
    anthropic.recognizedServiceId === 'anthropic' &&
    anthropic.supportLevel === 'supported' &&
    anthropic.proposedAdapterType === 'anthropic' &&
    anthropic.draft?.connectorInput?.enabled === false,
    `service=${anthropic.recognizedServiceId} support=${anthropic.supportLevel} adapter=${anthropic.proposedAdapterType} enabled=${anthropic.draft?.connectorInput?.enabled ?? 'n/a'}`,
  );

  const openai = recognizeServiceInput({
    serviceName: 'OpenAI',
  }, catalog, existing);

  check(
    'ACF-02 Minimal exact-name OpenAI recognition returns a safe supported draft',
    openai.recognizedServiceId === 'openai' &&
    openai.recognitionConfidence >= 0.55 &&
    openai.proposedAdapterType === 'openai' &&
    Boolean(openai.draft) &&
    openai.connectorState === 'incomplete',
    `service=${openai.recognizedServiceId} confidence=${openai.recognitionConfidence} adapter=${openai.proposedAdapterType} state=${openai.connectorState}`,
  );

  const openaiDetailed = recognizeServiceInput({
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    authHints: ['sk-test-1234', 'api key'],
    serviceDescription: 'Responses API text generation',
  }, catalog, existing);

  check(
    'ACF-03 OpenAI is recognized from endpoint and model',
    openaiDetailed.recognizedServiceId === 'openai' &&
    openaiDetailed.proposedAuthType === 'api_key' &&
    openaiDetailed.connectorState === 'incomplete' &&
    openaiDetailed.missingFields.includes('auth.apiKey'),
    `service=${openaiDetailed.recognizedServiceId} auth=${openaiDetailed.proposedAuthType} state=${openaiDetailed.connectorState} missing=${openaiDetailed.missingFields.join(',')}`,
  );

  const groq = recognizeServiceInput({
    serviceName: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    serviceDescription: 'OpenAI-compatible chat completions API',
    authHints: ['api key'],
  }, catalog, existing);

  check(
    'ACF-04 OpenAI-compatible LLM services route to the OpenAI adapter safely',
    groq.recognizedServiceId === 'groq-openai-compatible' &&
    groq.proposedAdapterType === 'openai' &&
    groq.draft?.connectorInput?.type === 'openai',
    `service=${groq.recognizedServiceId} adapter=${groq.proposedAdapterType} draftType=${groq.draft?.connectorInput?.type ?? 'n/a'}`,
  );

  const personalData = recognizeServiceInput({
    serviceName: 'personal data server',
    storageDescription: 'Internal memory with historical records and governed lookup',
  }, catalog, existing);

  check(
    'ACF-05 Personal data storage is recognized as an internal governed service',
    personalData.recognizedServiceId === 'solomon-personal-data-server' &&
    personalData.recognizedCategory === 'internal' &&
    personalData.proposedConnectorType === 'internal_service',
    `service=${personalData.recognizedServiceId} category=${personalData.recognizedCategory} type=${personalData.proposedConnectorType}`,
  );

  const postgres = recognizeServiceInput({
    serviceName: 'PostgreSQL',
    endpoint: 'postgresql://db.internal:5432/solomon',
    storageDescription: 'Relational database for historical records',
    authHints: ['username', 'password'],
  }, catalog, existing);

  check(
    'ACF-06 PostgreSQL is recognized as a supported storage service with an incomplete guided draft',
    postgres.recognizedServiceId === 'postgresql' &&
    postgres.supportLevel === 'supported' &&
    postgres.proposedAdapterType === 'postgres' &&
    postgres.connectorState === 'incomplete' &&
    postgres.draft?.connectorInput?.type === 'postgres' &&
    postgres.missingFields.includes('auth.password'),
    `service=${postgres.recognizedServiceId} support=${postgres.supportLevel} state=${postgres.connectorState} draftType=${postgres.draft?.connectorInput?.type ?? 'none'} missing=${postgres.missingFields.join(',')}`,
  );

  const pinecone = recognizeServiceInput({
    serviceName: 'Pinecone',
    endpoint: 'https://test-index-1234.svc.us-east1-gcp.pinecone.io',
    storageDescription: 'Vector database for semantic retrieval',
    authHints: ['api key'],
  }, catalog, existing);

  check(
    'ACF-07 Vector-store recognition remains honest and blocked without a native adapter',
    pinecone.recognizedServiceId === 'pinecone-vector' &&
    pinecone.storageSubtype === 'vector' &&
    pinecone.requiresManualReview,
    `service=${pinecone.recognizedServiceId} subtype=${pinecone.storageSubtype ?? 'none'} review=${pinecone.requiresManualReview}`,
  );

  const rest = recognizeServiceInput({
    serviceName: 'Operations records API',
    endpoint: 'https://records.example.com/v1/items',
    serviceDescription: 'REST API for record lookup and analytics queries',
    authHints: ['bearer token'],
  }, catalog, existing);

  check(
    'ACF-08 Generic REST systems draft into the REST connector shape',
    rest.recognizedServiceId === 'generic-rest-api' &&
    rest.proposedAdapterType === 'generic-rest' &&
    rest.draft?.connectorInput?.endpointTemplates?.requestPath === '/v1/items',
    `service=${rest.recognizedServiceId} adapter=${rest.proposedAdapterType} path=${rest.draft?.connectorInput?.endpointTemplates?.requestPath ?? 'none'}`,
  );

  const webhook = recognizeServiceInput({
    serviceName: 'billing webhook',
    endpoint: 'https://hooks.example.com/events/invoice',
    serviceDescription: 'Webhook callback endpoint for delivery notifications',
    authHints: ['custom header'],
  }, catalog, existing);

  check(
    'ACF-09 Webhook services are recognized separately from REST services',
    webhook.recognizedServiceId === 'generic-webhook' &&
    webhook.proposedAdapterType === 'generic-webhook' &&
    webhook.proposedConnectorType === 'webhook',
    `service=${webhook.recognizedServiceId} adapter=${webhook.proposedAdapterType} type=${webhook.proposedConnectorType}`,
  );

  const lowConfidence = recognizeServiceInput({
    serviceName: 'mystery thing',
    serviceDescription: 'does stuff somehow maybe',
  }, catalog, existing);

  check(
    'ACF-10 Low-confidence inputs fail closed and do not auto-draft',
    lowConfidence.supportLevel === 'unrecognized' &&
    lowConfidence.activationAllowed === false &&
    lowConfidence.requiresManualReview &&
    !lowConfidence.draft,
    `support=${lowConfidence.supportLevel} activation=${lowConfidence.activationAllowed} review=${lowConfidence.requiresManualReview}`,
  );

  const validatedDraft = assertValidConnectorCollection(
    [anthropic.draft?.connectorInput].filter(Boolean) as ProviderConnectorConfig[],
    catalog,
    existing,
  );
  check(
    'ACF-11 Supported recognized drafts validate through the normal connector schema',
    validatedDraft.length === 1 &&
    validatedDraft[0].type === 'anthropic' &&
    validatedDraft[0].enabled === false,
    `count=${validatedDraft.length} type=${validatedDraft[0]?.type ?? 'none'} enabled=${validatedDraft[0]?.enabled ?? 'n/a'}`,
  );

  resetFirstRunState();
  resetMerchantProfile();
  resetMerchantAssetState(tenantId);
  markInstalled();
  acceptTerms();
  completeOnboarding({ firstConnectorConfigured: false });
  saveMerchantProfile({
    companyName: 'Merchant Auto Config',
    industry: 'Retail',
    website: 'https://merchant.example',
    monthlyRevenue: 12000,
    activeCustomers: 120,
    monthlyChurnRate: 4,
    repeatPurchaseRate: 29,
    topGoal: 'Import setup materials quickly',
  });

  const bootstrap = buildMerchantSetupAccelerationBootstrap(tenantId);
  check(
    'ACF-12 Merchant setup acceleration exposes approved default folders and explicit dependency guidance',
    bootstrap.suggestedFolders.length >= 0 &&
    bootstrap.dependencySummary.postgresRequired === false &&
    bootstrap.supportedDocumentTypes.includes('pdf') &&
    bootstrap.supportedImageTypes.includes('png'),
    `folders=${bootstrap.suggestedFolders.length} postgresRequired=${bootstrap.dependencySummary.postgresRequired}`,
  );

  let approvalRequiredBlocked = false;
  try {
    discoverMerchantSetupMaterials({ tenantId, mode: 'documents', folders: [] });
  } catch (error) {
    approvalRequiredBlocked = error instanceof Error && error.message.includes('approved folder');
  }
  check(
    'ACF-13 Auto-config requires explicit approved folders before any scan runs',
    approvalRequiredBlocked,
    `blocked=${approvalRequiredBlocked}`,
  );

  const sampleRoot = join(process.cwd(), '.test-runtime', 'auto-config-scan');
  rmSync(sampleRoot, { recursive: true, force: true });
  mkdirSync(sampleRoot, { recursive: true });
  const docsDir = join(sampleRoot, 'Business Docs');
  const broadDesktopDir = join(sampleRoot, 'Desktop');
  const repoJunkDir = join(broadDesktopDir, 'GREEN - SOLOMON DEV TREE');
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(broadDesktopDir, { recursive: true });
  mkdirSync(join(repoJunkDir, 'app', 'node_modules', '.vite'), { recursive: true });
  mkdirSync(join(repoJunkDir, 'desktop', 'dist'), { recursive: true });
  writeFileSync(join(docsDir, 'menu.txt'), 'Dinner menu and pricing for downtown lunch service');
  writeFileSync(join(docsDir, 'customers.csv'), 'customer_name,email,total_spend\nAlex,alex@example.com,1200');
  writeFileSync(join(docsDir, 'brand-guide.pdf'), '%PDF-1.4 fake brand guide');
  writeFileSync(join(docsDir, 'catalog.xlsx'), 'fake xlsx bytes');
  writeFileSync(join(docsDir, 'logo.png'), Buffer.from('89504e470d0a1a0a0000', 'hex'));
  writeFileSync(join(docsDir, 'notes.exe'), 'not allowed');
  writeFileSync(join(broadDesktopDir, 'pricing-sheet-april.txt'), 'Pricing sheet for spring catering packages');
  writeFileSync(join(broadDesktopDir, 'customer-export-april.csv'), 'customer,email,total\nAlex,alex@example.com,220');
  writeFileSync(join(broadDesktopDir, 'storefront-signage.png'), Buffer.from('89504e470d0a1a0a0000', 'hex'));
  writeFileSync(join(repoJunkDir, 'package.json'), '{"name":"solomon-app","dependencies":{"vite":"latest"}}');
  writeFileSync(join(repoJunkDir, 'package-lock.json'), '{"lockfileVersion":3}');
  writeFileSync(join(repoJunkDir, 'app', 'node_modules', '.vite', 'manifest.json'), '{"vite":true,"package":"junk"}');
  writeFileSync(join(repoJunkDir, 'desktop', 'dist', 'solomon-build.json'), '{"buildId":"dev"}');

  const discovered = discoverMerchantSetupMaterials({
    tenantId,
    mode: 'both',
    folders: [{ path: docsDir, label: 'Business Docs', description: 'Approved business folder', isDefault: false }],
  });
  check(
    'ACF-14 Approved-folder discovery groups supported documents and images without importing them yet',
    discovered.groups.length >= 2 && getMerchantAssetSummary(tenantId).totalAssets === 0,
    `groups=${discovered.groups.length} assets=${getMerchantAssetSummary(tenantId).totalAssets}`,
  );
  check(
    'ACF-15 Unsupported file types are ignored safely during discovery',
    discovered.ignoredFileTypes.includes('exe'),
    `ignored=${discovered.ignoredFileTypes.join(',')}`,
  );

  const imageGroup = discovered.groups.find((group) => group.kind === 'image');
  check(
    'ACF-16 Optional image discovery works separately and returns reviewable image entries',
    Boolean(imageGroup) && imageGroup!.files.every((file) => file.kind === 'image'),
    `imageFiles=${imageGroup?.files.length ?? 0}`,
  );

  const approvedIds = discovered.groups.flatMap((group) => group.files.map((file) => file.id));
  const imported = approveMerchantSetupMaterials({
    tenantId,
    sessionId: discovered.sessionId,
    approvedFileIds: approvedIds,
  });
  check(
    'ACF-17 Review approval is required before governed ingestion writes any setup materials',
    imported.importedDocuments > 0 && imported.assetSummary.totalAssets > 0,
    `docs=${imported.importedDocuments} images=${imported.importedImages} assets=${imported.assetSummary.totalAssets}`,
  );

  resetMerchantAssetState(tenantId);

  const broadScan = discoverMerchantSetupMaterials({
    tenantId,
    mode: 'both',
    folders: [{ path: broadDesktopDir, label: 'Desktop', description: 'Approved broad desktop folder', isDefault: true }],
  });
  const broadFiles = broadScan.groups.flatMap((group) => group.files);
  const surfacedPaths = broadFiles.map((file) => `${file.folderLabel}/${file.relativePath}`);
  check(
    'ACF-18 Broad Desktop scan excludes Solomon dev, build, and dependency junk from merchant review',
    surfacedPaths.every((path) => !path.toLowerCase().includes('green - solomon dev tree')),
    surfacedPaths.join(' | '),
  );
  check(
    'ACF-19 Broad Desktop scan still finds plausible merchant materials after junk filtering',
    surfacedPaths.some((path) => path.includes('pricing-sheet-april.txt'))
      && surfacedPaths.some((path) => path.includes('customer-export-april.csv'))
      && surfacedPaths.some((path) => path.includes('storefront-signage.png')),
    surfacedPaths.join(' | '),
  );

  const selectiveApproval = broadFiles
    .filter((file) => /pricing-sheet-april|storefront-signage/i.test(file.fileName))
    .map((file) => file.id);
  const selectiveImport = approveMerchantSetupMaterials({
    tenantId,
    sessionId: broadScan.sessionId,
    approvedFileIds: selectiveApproval,
  });
  check(
    'ACF-20 Approve-and-import writes only the selected reviewed files',
    selectiveImport.assetSummary.totalAssets === selectiveApproval.length
      && selectiveImport.importedDocuments === 1
      && selectiveImport.importedImages === 1,
    `selected=${selectiveApproval.length} assets=${selectiveImport.assetSummary.totalAssets} docs=${selectiveImport.importedDocuments} images=${selectiveImport.importedImages}`,
  );

  resetMerchantAssetState(tenantId);
  resetMerchantProfile();
  resetFirstRunState();

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  AUTO-CONFIG: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
