#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const root=mkdtempSync(join(tmpdir(),'solomon-evidence-quality-'));
process.env.SOLOMON_DATA_DIR=join(root,'data');
process.env.SOLOMON_SECURE_ROOT=join(root,'secure');
process.env.SOLOMON_EVALUATION_RUNTIME_ROOT=resolve(process.cwd().endsWith('/server')?'../desktop/build/evaluation-runtime':'desktop/build/evaluation-runtime');
process.env.PLAYWRIGHT_BROWSERS_PATH=resolve(process.cwd().endsWith('/server')?'../desktop/build/playwright-browsers':'desktop/build/playwright-browsers');
mkdirSync(join(root,'data','sqlite'),{recursive:true});

async function main(){
  const [{initDb},{createTenant},telemetry,quality,playwright]=await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/evidence-telemetry.js'),
    import('../../server/src/runtime/website-quality-runtime.js'),
    import('../../server/node_modules/playwright/index.js'),
  ]);
  const chromium=(playwright as any).chromium??(playwright as any).default?.chromium;
  assert.ok(chromium,'Playwright Chromium API must load');
  // Honest SKIP when the demand-loaded telemetry runtime is absent: the pinned
  // @opentelemetry packages are optional and are not installed in this environment,
  // so evidence spans cannot be exercised. Not a pass, not a regression.
  if(telemetry.evidenceTelemetryStatus().state!=='AVAILABLE'){
    console.log('  SKIP (UNVERIFIED): @opentelemetry demand-load runtime is unavailable; evidence telemetry was not exercised.');
    console.log('\n=== EVIDENCE QUALITY RUNTIME: SKIPPED ===\n');
    process.exit(2);
  }
  initDb();
  createTenant('tenant-a','Evidence quality A');
  createTenant('tenant-b','Evidence quality B');
  assert.equal(telemetry.evidenceTelemetryStatus().state,'AVAILABLE');
  const operation=await telemetry.withEvidenceSpan({
    tenantId:'tenant-a',name:'proof.website.preview',engine:'codegen',attributes:{
      'website.preview_id':'preview-1','private.secret':'must-not-persist',
    },
  },async(trace)=>({ok:true,evidencePacketId:'packet-1',trace}));
  assert.equal(operation.trace.enabled,true);
  const spans=telemetry.listEvidenceTraceSpans('tenant-a',operation.trace.traceId??undefined);
  assert.equal(spans.length,1);
  assert.equal(spans[0]?.evidencePacketId,'packet-1');
  assert.equal(spans[0]?.attributes['website.preview_id'],'preview-1');
  assert.equal(Object.hasOwn(spans[0]?.attributes??{},'private.secret'),false);
  assert.equal(telemetry.listEvidenceTraceSpans('tenant-b').length,0);

  const status=quality.websiteQualityStatus();
  assert.equal(status.axeCore,true);
  assert.equal(status.lighthouse,true);
  assert.equal(quality.lighthousePackageVersion(),'13.4.1');
  const fixtureServer=createServer((_request,response)=>{
    response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    response.end('<!doctype html><html><head><title>Proof</title></head><body><main><button></button><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></main></body></html>');
  });
  await new Promise<void>((resolve,reject)=>fixtureServer.listen(0,'127.0.0.1',()=>resolve()).once('error',reject));
  const fixtureAddress=fixtureServer.address() as AddressInfo;
  let browser;
  try{
    browser=await chromium.launch({headless:true});
  }catch(error){
    // The Chromium browser binary is a genuine prerequisite (Playwright browsers are not
    // downloaded in this environment). Honest SKIP rather than a false failure.
    await new Promise<void>((resolve)=>fixtureServer.close(()=>resolve()));
    console.log(`  SKIP (UNVERIFIED): Chromium browser binary is not installed (${error instanceof Error?error.message.split('\n')[0]:String(error)}); the axe browser audit was not exercised.`);
    console.log('\n=== EVIDENCE QUALITY RUNTIME: SKIPPED ===\n');
    process.exit(2);
  }
  try{
    const page=await browser.newPage();
    await page.goto(`http://127.0.0.1:${fixtureAddress.port}/`);
    const audit=await quality.runAxeOnObservedPage(page);
    assert.equal(audit.state,'AUDITED',audit.error??'axe audit failed');
    assert.equal(audit.version,'4.12.1');
    assert.ok(audit.violationCount>0,'known inaccessible fixture must produce real axe findings');
    await page.close();
  }finally{
    await browser.close();
    await new Promise<void>((resolve,reject)=>fixtureServer.close((error)=>error?reject(error):resolve()));
  }
  console.log('EVIDENCE_QUALITY_RUNTIME PASS · local OTel spans persisted tenant-scoped + real axe 4.12.1 browser audit + Lighthouse 13.4.1 pin');
}

main().catch((error)=>{console.error(error);process.exit(1);});
