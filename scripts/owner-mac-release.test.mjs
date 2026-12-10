import test from 'node:test';import assert from 'node:assert/strict';
import {compareTags,checkAssetReceipt} from './owner-mac-release.mjs';
test('stable release order, no prereleases or malformed tags',()=>{assert(compareTags('v4.6.0','v4.5.3')>0);assert(compareTags('v4.5.3','v4.6.0')<0);assert.equal(compareTags('v4.6.0','v4.6.0'),0);assert.throws(()=>compareTags('v4.6.0-rc','v4.5.3'));});
test('remote draft must contain exact finished uploads',()=>{
 const a={name:'kingmaker-manifest.json',size:123,sha256:'8'.repeat(64)};
 const b={name:a.name,size:123,digest:'sha256:'+a.sha256,state:'uploaded'};
 assert.doesNotThrow(()=>checkAssetReceipt([a],[b]));
 for(const changed of [{state:'new'},{digest:null},{size:42},{name:'other'}])assert.throws(()=>checkAssetReceipt([a],[{...b,...changed}]));
 assert.throws(()=>checkAssetReceipt([a],[]));
});
