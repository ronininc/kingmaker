import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalSharedAssetsMirror} from '../lib/local-shared-assets-mirror.mjs';

test('daily reservation survives restart and rejected data leaves the previous mirrored catalog intact',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'launcher-daily-mirror-')));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const first=await createLocalSharedAssetsMirror({directory});
 const claim={day:'2026-12-09',at:1796800000000};
 assert.equal(await first.claimDay(claim),true);
 assert.equal(await (await createLocalSharedAssetsMirror({directory})).claimDay(claim),false);
 const snapshots={'ronin-skill-library':Buffer.from('signed-feed-1'),'kingmaker-brain-library':Buffer.from('signed-feed-2')};
 await first.replaceVerifiedMirror({snapshot:{snapshots},verdict:{ok:true}});
 await assert.rejects(first.replaceVerifiedMirror({snapshot:{snapshots:{}},verdict:{ok:false}}),/unverified/);
 assert.equal(await readFile(join(directory,'ronin-skill-library.json'),'utf8'),'signed-feed-1');
 await assert.rejects(first.claimDay({day:'../../etc',at:1}),/invalid/);
});
