import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engageHeavyJobDeferral, requireHeavyJobClearance, HeavyJobDeferredError, __resetMemoryPressureGuardrail } from '../../server/src/runtime/memory-pressure-guardrail.js';
import { launchWithSlot, activeBrowserSlots } from '../../server/src/runtime/browser-instance-mutex.js';
import { renderWithGodot } from '../../server/src/runtime/godot-render-lane.js';

async function main() {
  __resetMemoryPressureGuardrail();
  await requireHeavyJobClearance();
  engageHeavyJobDeferral(60000);
  await assert.rejects(requireHeavyJobClearance(0),HeavyJobDeferredError);
  let launched=0;
  await assert.rejects(launchWithSlot(async()=>{launched++;return new EventEmitter();}),HeavyJobDeferredError);
  assert.equal(launched,0); assert.equal(activeBrowserSlots(),0);
  console.log('PASS sustained pressure refuses browser launch after bounded wait');
  __resetMemoryPressureGuardrail();
  const browser=await launchWithSlot(async()=>new EventEmitter());
  const pending=launchWithSlot(async()=>{launched++;return new EventEmitter();});
  // Let the second call reach the occupied slot before pressure changes.
  await new Promise(r=>setTimeout(r,10));
  engageHeavyJobDeferral(60000); browser.emit('disconnected');
  await assert.rejects(pending,HeavyJobDeferredError);
  assert.equal(launched,0); assert.equal(activeBrowserSlots(),0);
  console.log('PASS pressure arising in the browser queue refuses launch and releases the slot');
  __resetMemoryPressureGuardrail();
  await assert.rejects(launchWithSlot(async()=>{throw new Error('launch failed');}),/launch failed/);
  assert.equal(activeBrowserSlots(),0);
  const recovered=await launchWithSlot(async()=>new EventEmitter());
  recovered.emit('close'); assert.equal(activeBrowserSlots(),0);
  console.log('PASS normal launch recovers after deferral and exceptions do not leak the slot');

  const dir=mkdtempSync(join(tmpdir(),'godot-admission-'));
  const marker=join(dir,'spawned'); const fake=join(dir,'renderer');
  writeFileSync(fake,`#!/bin/sh\ntouch '${marker}'\n`,{mode:0o755});
  const output=join(dir,'existing.mp4'); writeFileSync(output,'retained output');
  engageHeavyJobDeferral(60000);
  const result=await renderWithGodot({spec:{parameters:[]} as any,outputPath:output,workDir:join(dir,'work'),env:{...process.env,SOLOMON_GODOT_BIN:fake,SOLOMON_FFMPEG_BIN:fake}});
  assert.equal(result.rendered,false);
  assert.equal((result as any).code,'MEMORY_PRESSURE_DEFERRED');
  assert.equal(existsSync(marker),false);
  assert.equal(existsSync(join(dir,'work')),false);
  assert.equal(readFileSync(output,'utf8'),'retained output');
  console.log('PASS Godot returns deferred without launching, creating a project or deleting existing output');
  __resetMemoryPressureGuardrail();
}
main().catch(error=>{__resetMemoryPressureGuardrail();console.error(error);process.exitCode=1;});
