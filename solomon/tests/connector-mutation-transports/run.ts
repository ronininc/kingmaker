#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('solomon-connector-mutations-');
  await bootstrapMetaGovernanceStorage();
  const { executeConnectorTransport } = await import('../../server/src/runtime/connector-transports.js');
  const requests: Array<{url:string; method:string; body:string}> = [];
  let liveCloverItems = [{ id:'itm_latte', name:'Latte', price:450, hidden:false }];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request={ url:String(input), method:String(init?.method ?? 'GET'), body:String(init?.body ?? '') };
    requests.push(request);
    return new Response(request.method==='GET'&&/\/items$/.test(request.url)?JSON.stringify({elements:liveCloverItems}):'{"id":"provider-receipt"}', { status:200, headers:{'content-type':'application/json'} });
  };
  const credential = (adapterId:string, envKey:string, scopes:string[]) => ({ tenantId:'primary', adapterId, connectionId:'default', configured:true, scopes, secretStored:false, secretReference:`env:${envKey}`, tokenRefreshReady:true, lastFailure:null } as any);
  const proposal = (adapterId:string, service:string, action:string, actionKind:'send'|'apply', payload:Record<string,unknown>) => ({ proposalId:`proof-${service}-${action}`, tenantId:'primary', adapterId, connectionId:'default', merchantAccountId:null, dataScopeId:null, actionKind, providerServiceId:service, providerActionId:action, requiredScopeGroups:[], naturalLanguageRequest:`prove ${service}.${action}`, payload, state:'APPROVED', owner:'owner', blockers:[], resources:['credential','target'], capacityDecision:'proceed', evidencePacketRequired:true, digitalTwinObjectsRequired:true, operatorConfirmationRequired:true, approvedBy:'owner', approvalAuthMethod:'SESSION', rollbackPlan:{available:true,steps:['restore prior state']}, auditIds:[], createdAt:new Date().toISOString(), updatedAt:new Date().toISOString() } as any);
  try {
    process.env.PROOF_GOOGLE_TOKEN = 'google-token';
    const google = credential('gmail','PROOF_GOOGLE_TOKEN',['https://www.googleapis.com/auth/spreadsheets']);
    const sheets = await executeConnectorTransport({ adapterId:'gmail', credential:google, proposal:proposal('gmail','google_sheets','updateValues','apply',{spreadsheetId:'sheet-1',range:'Ops!A1:B2',values:[[1,2]]}) });
    assert.equal(sheets.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/sheets\.googleapis\.com\/v4\/spreadsheets\/sheet-1\/values\/Ops!A1%3AB2/); assert.equal(requests.at(-1)!.method,'PUT');
    const calendar = await executeConnectorTransport({ adapterId:'gmail', credential:google, proposal:proposal('gmail','google_calendar','createEvent','apply',{calendarId:'primary',event:{summary:'Proof'}}) });
    assert.equal(calendar.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/calendar\/v3\/calendars\/primary\/events$/);
    const drive = await executeConnectorTransport({ adapterId:'gmail', credential:google, proposal:proposal('gmail','google_drive','updateFile','apply',{fileId:'file-1',metadata:{name:'Updated'}}) });
    assert.equal(drive.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/drive\/v3\/files\/file-1$/);
    const docs = await executeConnectorTransport({ adapterId:'gmail', credential:google, proposal:proposal('gmail','google_docs','updateDocument','apply',{documentId:'doc-1',requests:[{insertText:{text:'proof'}}]}) });
    assert.equal(docs.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/documents\/doc-1:batchUpdate$/);
    const gmail = await executeConnectorTransport({ adapterId:'gmail', credential:google, proposal:proposal('gmail','gmail','sendMessage','send',{to:'owner@example.com',subject:'Proof',body:'Hello'}) });
    assert.equal(gmail.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/gmail\/v1\/users\/me\/messages\/send$/);

    process.env.PROOF_CHAT_TOKEN = 'chat-token';
    const chat = await executeConnectorTransport({ adapterId:'google_chat', credential:credential('google_chat','PROOF_CHAT_TOKEN',['chat.messages.create']), proposal:proposal('google_chat','google_chat','sendMessage','send',{parent:'spaces/space-1',text:'Hello'}) });
    assert.equal(chat.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/chat\.googleapis\.com\/v1\/spaces\/space-1\/messages$/);

    process.env.PROOF_SMS = JSON.stringify({accountSid:'AC123',authToken:'secret',from:'+15550000001'});
    const sms = await executeConnectorTransport({ adapterId:'sms_twilio', credential:credential('sms_twilio','PROOF_SMS',['messages.create']), proposal:proposal('sms_twilio','messages_sms','sendMessage','send',{to:'+15550000002',body:'proof'}) });
    assert.equal(sms.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/api\.twilio\.com/);

    process.env.PROOF_CLOVER = JSON.stringify({token:'clover-token',merchantId:'merchant-1',baseUrl:'https://sandbox.dev.clover.com/v3'});
    const clover = await executeConnectorTransport({ adapterId:'clover', credential:credential('clover','PROOF_CLOVER',['merchant.write']), proposal:proposal('clover','clover','refundPayment','apply',{paymentId:'payment-1',amount:500}) });
    assert.equal(clover.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/merchants\/merchant-1\/payments\/payment-1\/refunds$/);

    // GOVERNED CLOVER WRITE LANE WIRING — the verbatim endpoint/body opening is
    // closed; menu writes only pass through authorizeCloverWrite and a fresh
    // provider preflight after explicit operator confirmation.
    // 1) An ungoverned verbatim write (endpoint/body, no typed op/snapshot/auth) is
    //    refused and NOTHING is transmitted to Clover.
    const beforeUngoverned = requests.length;
    const ungoverned = await executeConnectorTransport({ adapterId:'clover', credential:credential('clover','PROOF_CLOVER',['merchant.write']), proposal:proposal('clover','clover','applyMenu','apply',{ endpoint:'items', body:{ price:999 } }) });
    assert.equal(ungoverned.state,'BLOCKED'); assert.match(ungoverned.summary,/governed write lane/i); assert.equal(requests.length, beforeUngoverned);

    const cloverSnapshot = { snapshotId:'snap-1', merchantName:'Test Cafe', merchantIdStatus:'CONFIGURED', menuReadStatus:'READ_SUCCEEDED', items:[{ label:'Latte', itemId:'itm_latte', modifierGroups:[], priceCents:450, hidden:false }], rawConnectorPayloadStored:false, rawSecretsStored:false, writeEnabled:false, applyEnabled:false, liveCloverIngestionClaimed:false };
    const cloverOp = { kind:'SET_ITEM_PRICE', itemId:'itm_latte', expectedLabel:'Latte', expectedCurrent:450, next:500 };
    const cloverAuth = { requestedBy:'clerk', approvedBy:'owner', approverAuthMethod:'ROOT_LOCAL', approvedAt:new Date().toISOString(), diffPresented:'Latte: $4.50 -> $5.00' };
    // 2) The authenticated proposal confirmation IS the user authority gate.
    //    No stale env/feature switch may block a fully verified connector action.
    const applied = await executeConnectorTransport({ adapterId:'clover', credential:credential('clover','PROOF_CLOVER',['merchant.write']), proposal:proposal('clover','clover','applyMenu','apply',{ operations:[cloverOp], snapshot:cloverSnapshot, authorization:cloverAuth }) });
    assert.equal(applied.state,'EXECUTED'); assert.match(requests.at(-1)!.url,/merchants\/merchant-1\/items\/itm_latte$/); assert.match(requests.at(-1)!.body,/"price":500/);

    // 3) If Clover changed after Solomon's cached read, preflight refuses and no
    // mutation follows the fresh GET.
    liveCloverItems=[{id:'itm_latte',name:'Latte',price:475,hidden:false}];
    const beforeDrift=requests.length;
    const drifted = await executeConnectorTransport({ adapterId:'clover', credential:credential('clover','PROOF_CLOVER',['merchant.write']), proposal:proposal('clover','clover','applyMenu','apply',{ operations:[cloverOp], snapshot:cloverSnapshot, authorization:cloverAuth }) });
    assert.equal(drifted.state,'BLOCKED'); assert.match(drifted.summary,/changed after the stored read/i); assert.equal(requests.length,beforeDrift+1); assert.equal(requests.at(-1)!.method,'GET');

    console.log(`connector mutation transports PASS (${requests.length} exact provider requests)`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
