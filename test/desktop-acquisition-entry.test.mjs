import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createDesktopAcquisitionEntry} from '../lib/desktop-acquisition-entry.mjs';
import {createGithubToolDiscovery} from '../lib/github-tool-discovery.mjs';
import {createReviewedDocumentWorkflow} from '../lib/desktop-reviewed-documents.mjs';
import {mkdtemp,writeFile,readFile,rm,readdir,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('desktop request searches by public capability and waits for owner in the same chat',async()=>{
  const calls=[]; const output=[];
  const api={
    use:async(id,args)=>{calls.push(['use',id,args]);return {output:'verified.docx',receipt:{outputSha256:'a'.repeat(64)}};},
    enqueueInstall:async()=>{calls.push(['enqueue']);return {id:'id',state:'queued'};},
    status:async()=>({state:'ready'}),
    replay:async()=>({output:'new.docx',receipt:{tool:'pandoc',outputSha256:'b'.repeat(64)}}),
  };
  const bindings=new Map();
  const makeEntry=()=>createDesktopAcquisitionEntry({
    document:{supported:true,api,saveBinding:async(k,v)=>bindings.set(k,v),readBinding:async k=>bindings.get(k),withInput:(path,run)=>{calls.push(['input',path]);return run('/temporary');}},
    discover:async query=>{calls.push(['search',query]);return {candidates:[
      {repository:'unreviewed/docx',license:'MIT'},
      {repository:'jgm/pandoc',license:'GPL-2.0'},
    ]};},
    say:async line=>output.push(line),deliver:async paths=>calls.push(['deliver',paths]),
  });
  const entry=makeEntry();
  const req=(text,attachments=[],conversation='abc',source='typed')=>({text,attachments,conversation,source});
  assert.equal(await entry(req('Turn this Markdown into a Word document',['/private/client.md'])),true);
  assert.deepEqual(calls,[['search',{terms:['markdown','docx'],limit:6,exactPhrase:false,licenses:['mit','apache-2.0','gpl-2.0']}]]);
  assert.match(output.at(-1),/GPL-2.0/);
  assert.equal(await entry(req('Use Pandoc and keep it',[],'xyz')),false);
  assert.equal(await entry(req('Use Pandoc and keep it',[],'abc','job')),false);
  assert.equal(calls.length,1);
  assert.equal(await entry(req('Use Pandoc and keep it')),true);
  assert.deepEqual(calls.map(([call])=>call),['search','input','use','deliver','enqueue']);
  const fresh=makeEntry();
  await fresh(req('skill status'));
  assert.match(output.at(-1),/passed review/);
  await fresh(req('Use the saved document skill to convert this into a Word file',['/private/new.md']));
  assert.deepEqual(calls.at(-1),['deliver',['new.docx']]);
});

test('hosted Mac: desktop chat handler finds Pandoc without it on PATH, then produces a Word file', {
  skip:process.env.KINGMAKER_TEST_ACQUIRE_PANDOC!=='1',timeout:150_000,
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'kingmaker-desktop-route-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const input=join(root,'brief.md');
  await writeFile(input,'# Field note\n\nVerify the pickup window before launch.\n');
  const messages=[]; const files=[]; const evidence=[];
  const entry=createDesktopAcquisitionEntry({
    document:createReviewedDocumentWorkflow({state:root}),
    discover:createGithubToolDiscovery(),say:async msg=>messages.push(msg),
    deliver:async ([path])=>files.push(await readFile(path)),
    record:(stage,data)=>evidence.push({stage,...data}),
  });
  const run=(text,attachments=[])=>entry({text,attachments,conversation:'hosted-doc-route',source:'typed'});
  assert.equal(await run('Turn this Markdown into a Word document',[input]),true);
  assert.match(messages.at(-1),/jgm\/pandoc/,messages.at(-1));
  assert.equal(files.length,0);
  assert.equal(await run('Use Pandoc'),true);
  assert.match(messages.at(-1),/verified the file format/);
  assert.equal(files.length,1);
  const doc=join(root,'delivered.docx');
  await writeFile(doc,files[0]);
  const {execFileSync}=await import('node:child_process');
  assert.match(execFileSync('/usr/bin/unzip',['-p',doc,'word/document.xml'],{encoding:'utf8'}),/Verify the pickup window before launch\./);
  assert.match(evidence.at(-1).sha256,/^[a-f0-9]{64}$/);
});

test('hosted Mac: reviewed-method restart and offline replay with a test scanner verdict', {
  skip:process.env.KINGMAKER_TEST_ACQUIRE_PANDOC!=='1',timeout:210_000,
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'kingmaker-skill-restart-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const first=join(root,'first.md'), second=join(root,'second.md');
  await writeFile(first,'# First brief\n\nThe original brief has different content.\n');
  await writeFile(second,'# Second brief\n\nThe new brief must survive an offline replay.\n');
  const messages=[],outputs=[];
  // A labeled fixture: this checks retention/replay, not authentication of Scripture Armor.
  const scan=async bytes=>({sha256:createHash('sha256').update(bytes).digest('hex'),record:{verdict:'pass'}});
  const initial=createReviewedDocumentWorkflow({state:root,scan});
  const setup=(document,discover)=>createDesktopAcquisitionEntry({
    document,discover,say:async msg=>messages.push(msg),
    deliver:async ([path])=>outputs.push(await readFile(path)),
  });
  const typed=(text,attachments=[])=>({text,attachments,conversation:'hosted-restart-test',source:'typed'});
  const initialEntry=setup(initial,createGithubToolDiscovery());
  await initialEntry(typed('Turn this Markdown into a Word document',[first]));
  assert.match(messages.at(-1),/jgm\/pandoc/);
  await initialEntry(typed('Use Pandoc and keep it'));
  await initial.api.drain();
  let blockedNetworkCalls=0;
  const offline=async()=>{blockedNetworkCalls++;throw Error('External access denied in restart test');};
  const fresh=setup(createReviewedDocumentWorkflow({state:root,scan:offline,fetchArchive:offline}),offline);
  await fresh(typed('skill status'));
  assert.match(messages.at(-1),/passed review/);
  await fresh(typed('Use the saved document skill to turn this into a Word document',[second]));
  assert.match(messages.at(-1),/reused the reviewed skill/);
  assert.equal(outputs.length,2);
  const result=join(root,'new.docx');
  await writeFile(result,outputs[1]);
  const {execFileSync}=await import('node:child_process');
  const xml=execFileSync('/usr/bin/unzip',['-p',result,'word/document.xml'],{encoding:'utf8'});
  assert.match(xml,/The new brief must survive an offline replay\./);
  assert.doesNotMatch(xml,/The original brief has different content/);
  const cache=join(root,'reviewed-document-skill');
  const [archive]= (await readdir(cache)).filter(name=>name.endsWith('.zip'));
  assert.ok(archive);
  await unlink(join(cache,archive));
  await fresh(typed('Use the saved document skill to turn this into a Word document',[second]));
  assert.match(messages.at(-1),/couldn’t verify/);
  assert.equal(outputs.length,2);
  assert.equal(blockedNetworkCalls,0);
});
