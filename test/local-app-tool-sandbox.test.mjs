import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeMacAppToolInvocation} from '../lib/local-app-tool-sandbox.mjs';
const nodeRoot='/opt/homebrew/Cellar/node/26.4.0';
const roots={node:nodeRoot+'/bin/node',nodeRoot,workDir:'/private/tmp/km-test-work',
 packageDir:'/private/tmp/km-test-package',entryPath:'/private/tmp/km-test-package/vite/bin/vite.js',
 dependencyRoots:['/opt/homebrew/Cellar/openssl@3/3.5.0']};
test('build uses fixed args and a clean, offline workspace',()=>{
 const v=makeMacAppToolInvocation({...roots,operation:'build'});
 assert.equal(v.executable,'/usr/bin/sandbox-exec');
 assert.deepEqual(v.args.slice(-4),['build','--outDir','dist','--emptyOutDir']);
 assert.equal(v.options.cwd,roots.workDir);
 assert.equal(v.options.env.HOME,roots.workDir);
 assert.ok(v.args.some(a=>a.includes('(deny network*)')));
 assert.ok(v.args.some(a=>a.includes('(deny process-fork)')));
 assert.ok(v.args.some(a=>a.includes('(allow file-write* (subpath (param "WORK"))')));
});
test('cannot choose another host runtime, escape scratch, or supply raw CLI actions',()=>{
 for(const invalid of [
   {operation:'--inspect'}, {packageDir:roots.workDir}, {nodeRoot:'/Users/test',node:'/Users/test/bin/node'},
   {dependencyRoots:['/Users/test']}, {entryPath:roots.packageDir+'/../other.js'}, {workDir:'/Users/test'},
   {entryPath:'/private/tmp/km-test-package-old/vite/bin/vite.js'},
 ]){
   assert.throws(()=>makeMacAppToolInvocation({...roots,operation:'version',...invalid}));
 }
});
