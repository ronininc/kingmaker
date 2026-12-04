import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ResidentSystemSpeech } from '../../server/src/runtime/resident-system-tts.js';

async function main() {
  const proof = fileURLToPath(new URL('../../.test-runtime/', import.meta.url)); mkdirSync(proof, { recursive: true });
  const root = mkdtempSync(join(proof, 'solomon-speech-test-'));
  const fake = join(root, 'worker.cjs');
  writeFileSync(fake, `#!/usr/bin/env node
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', line => {
 const q=JSON.parse(line); if(q.cancel || q.text==='hang')return;
 if(q.text==='malformed'){console.log('{bad');return;}
 const a=Buffer.alloc(46);a.write('RIFF');a.writeUInt32LE(38,4);a.write('WAVE',8);a.writeUInt32LE(2,40);a.writeInt16LE(100,44);
 const result={id:q.id,ok:true,audioBase64:a.toString('base64'),sampleRate:22050};
 console.log(JSON.stringify({...result,id:q.id+100}));
 setTimeout(()=>console.log(JSON.stringify(result)),15);
});
`, { mode: 0o700 });
  const speech = new ResidentSystemSpeech(fake, 2000, 250);
  try {
    const [a,b] = await Promise.all([speech.synthesize({text:'first'}),speech.synthesize({text:'second'})]);
    assert.ok(a.ok && b.ok, 'serialized requests ignore stale response IDs');
    const controller = new AbortController();
    const pidBeforeCancellation = (speech as any).child.pid;
    const hang = speech.synthesize({text:'hang'}, controller.signal);
    const next = speech.synthesize({text:'after cancellation'});
    controller.abort();
    assert.equal((await hang).ok,false); assert.equal((await next).ok,true);
    assert.equal((speech as any).child.pid, pidBeforeCancellation, 'cancellation preserves the warmed native process');
    assert.equal((await speech.synthesize({text:'malformed'})).ok,false);
    assert.equal((await speech.synthesize({text:'after worker failure'})).ok,true);
    assert.equal((await speech.synthesize({text:'x'.repeat(6001)})).ok,false);
    await speech.warm();
    const warmPid = (speech as any).child.pid;
    await new Promise(resolve=>setTimeout(resolve,150));
    const idleAt = speech.snapshot().idleAt;
    await speech.warm();
    assert.equal(speech.snapshot().idleAt, idleAt, 'a warm readiness check does not extend idle residency');
    assert.equal((speech as any).child?.pid, warmPid);
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.equal((speech as any).child, null, 'actual synthesis idle deadline releases native worker');
    assert.equal(speech.snapshot().state, 'cold');
    assert.equal((await speech.synthesize({text:'after idle shutdown'})).ok,true);
    console.log('PASS resident speech: queue, stale IDs, cancellation, worker failure, bounds, non-renewing readiness, idle restart');
  } finally { speech.dispose(); rmSync(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
